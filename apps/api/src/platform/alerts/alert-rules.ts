// The operator alert rules. evaluateRules is pure (no clock, no I/O): the tick builds a snapshot of the system
// and of one tenant, and the rules turn it into occurrences, each with a dedupe key so it is sent once.
// Alert text holds counts, job names and ids, never record contents (design-platform risk 12).
import type { AlertRule } from '@bos/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { READ_ONLY } from '../db/tx';
import { MetricsService } from '../obs/metrics.service';
import { workerHealth } from '../queue/worker-health';
import { ALERTS_JOB_PREFIX, BACKUP_KINDS, type BackupKind } from './alerts.constants';
import { OpsGauges } from './alerts.metrics';
import { AlertsService } from './alerts.service';
import {
  AlertsStore,
  DATABASE_SIZE_SERIES,
  fileStoreSizeSeries,
  type RestoreDrillLast,
} from './alerts.store';
import {
  QUEUE_COUNTS_SOURCE,
  QUEUE_FAILED_WINDOW_SECONDS,
  type QueueCounts,
  type QueueCountsSource,
} from './queue-counts';

export { QUEUE_FAILED_WINDOW_SECONDS };
export const QUEUE_BACKLOG_THRESHOLD = 500;
export const QUEUE_BACKLOG_FOR_SECONDS = 300;
export const OUTBOX_OLDEST_PENDING_SECONDS = 900;
/** A dead row counts as "just died" while its last scheduled attempt is younger than this. */
export const OUTBOX_DEAD_LOOKBACK_SECONDS = 7_200;
export const BACKUP_STALE_SECONDS = 26 * 3_600;
/** A drill runs weekly; one that has not finished for this long counts as missing. */
export const RESTORE_DRILL_STALE_SECONDS = 8 * 86_400;
export const GROWTH_WINDOW_DAYS = 7;
export const GROWTH_RATIO = 1.2;
/** Growth is not judged below this size a week ago: a small base grows 20% from a few uploads. */
export const GROWTH_MIN_BASE_BYTES = 104_857_600;

export interface AlertOccurrence {
  rule: AlertRule;
  message: string;
  dedupeKey: string;
}

type OutboxStatus = 'pending' | 'sending' | 'sent' | 'dead' | 'cancelled';
const OUTBOX_STATUSES: readonly OutboxStatus[] = [
  'pending',
  'sending',
  'sent',
  'dead',
  'cancelled',
];

export interface OpsSnapshot {
  nowMs: number;
  /** When this worker process built the evaluator. */
  startedAtMs: number;
  /** MetricsService.lastHeartbeatSeconds: 0 before the first heartbeat. */
  lastHeartbeatSeconds: number;
  queues: readonly QueueCounts[];
  /** queue name -> unix seconds since when its waiting count has been above the threshold. Absent when it is not. */
  backlogSince: Readonly<Record<string, number>>;
  backupLastSuccessSeconds: Readonly<Record<BackupKind, number | null>>;
  /** The last result restore-drill.sh published; null when none was ever published. */
  restoreDrillLast: RestoreDrillLast | null;
  outbox: Readonly<Record<OutboxStatus, number>>;
  oldestPendingSeconds: number | null;
  recentDead: readonly { id: string; template: string; resendCount: number }[];
  databaseSizeBytes: number;
  databaseSizeBytesWeekAgo: number | null;
  fileStoreSizeBytes: number;
  fileStoreSizeBytesWeekAgo: number | null;
}

function grew(now: number, weekAgo: number | null): weekAgo is number {
  return weekAgo !== null && weekAgo >= GROWTH_MIN_BASE_BYTES && now > weekAgo * GROWTH_RATIO;
}

function growthPercent(now: number, weekAgo: number): number {
  return Math.floor((now / weekAgo - 1) * 100);
}

/** Pure: the occurrences the rules find in one snapshot. No clock, no I/O. */
export function evaluateRules(snapshot: OpsSnapshot): AlertOccurrence[] {
  const { nowMs } = snapshot;
  const nowSec = Math.floor(nowMs / 1000);
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const hour = Math.floor(nowSec / 3600);
  const out: AlertOccurrence[] = [];

  for (const q of snapshot.queues) {
    const since = snapshot.backlogSince[q.queue];
    if (
      since !== undefined &&
      q.waiting > QUEUE_BACKLOG_THRESHOLD &&
      nowSec - since >= QUEUE_BACKLOG_FOR_SECONDS
    ) {
      out.push({
        rule: 'queue.backlog',
        dedupeKey: `queue.backlog:${q.queue}:${since}`,
        message: `Queue ${q.queue} has ${q.waiting} waiting jobs (more than 500 for 5 minutes).`,
      });
    }
  }

  for (const q of snapshot.queues) {
    const first = q.recentFailed[0];
    if (first === undefined) continue;
    out.push({
      rule: 'queue.failed',
      dedupeKey: `queue.failed:${q.queue}:${first.jobId}`,
      message: `Queue ${q.queue}: job ${first.jobName} failed. ${q.recentFailed.length} failed in the last 5 minutes.`,
    });
  }

  const lastHeartbeatMs = snapshot.lastHeartbeatSeconds * 1000;
  if (!workerHealth({ nowMs, startedAtMs: snapshot.startedAtMs, lastHeartbeatMs }).ok) {
    const silent = Math.floor((nowMs - Math.max(snapshot.startedAtMs, lastHeartbeatMs)) / 1000);
    out.push({
      rule: 'worker.heartbeat',
      dedupeKey: `worker.heartbeat:${hour}`,
      message: `The worker has processed no heartbeat for ${silent} seconds.`,
    });
  }

  for (const row of snapshot.recentDead) {
    out.push({
      rule: 'outbox.dead',
      dedupeKey: `outbox.dead:${row.id}:${row.resendCount}`,
      message: `An email (template ${row.template}) failed every retry and was marked dead. Outbox row ${row.id}.`,
    });
  }

  const oldest = snapshot.oldestPendingSeconds;
  if (oldest !== null && oldest >= OUTBOX_OLDEST_PENDING_SECONDS) {
    out.push({
      rule: 'outbox.oldest',
      dedupeKey: `outbox.oldest:${hour}`,
      message: `The oldest unsent email has waited ${Math.floor(oldest / 60)} minutes.`,
    });
  }

  for (const kind of BACKUP_KINDS) {
    const last = snapshot.backupLastSuccessSeconds[kind];
    // A null time fires nothing: no backup heartbeat was ever recorded (X-G02 writes it).
    if (last === null || nowSec - last <= BACKUP_STALE_SECONDS) continue;
    out.push({
      rule: 'backup.stale',
      dedupeKey: `backup.stale:${kind}:${day}`,
      message: `The last successful ${kind} backup is ${Math.floor((nowSec - last) / 3600)} hours old.`,
    });
  }

  const dbNow = snapshot.databaseSizeBytes;
  const dbWeekAgo = snapshot.databaseSizeBytesWeekAgo;
  if (grew(dbNow, dbWeekAgo)) {
    out.push({
      rule: 'database.growth',
      dedupeKey: `database.growth:${day}`,
      message: `The database grew ${growthPercent(dbNow, dbWeekAgo)}% in 7 days: ${formatBytes(dbWeekAgo)} to ${formatBytes(dbNow)}.`,
    });
  }

  const filesNow = snapshot.fileStoreSizeBytes;
  const filesWeekAgo = snapshot.fileStoreSizeBytesWeekAgo;
  if (grew(filesNow, filesWeekAgo)) {
    out.push({
      rule: 'storage.growth',
      dedupeKey: `storage.growth:${day}`,
      message: `Stored files grew ${growthPercent(filesNow, filesWeekAgo)}% in 7 days: ${formatBytes(filesWeekAgo)} to ${formatBytes(filesNow)}.`,
    });
  }

  // A null result fires nothing: no drill ever published on this server (the timer is not installed yet).
  const drill = snapshot.restoreDrillLast;
  if (drill !== null && drill.result === 'fail') {
    out.push({
      rule: 'restore_drill.failed',
      dedupeKey: `restore_drill.failed:fail:${drill.at}`,
      message: `The restore drill failed at step ${drill.step ?? 'unknown'}. Run backup/restore-drill.sh on the server to see why.`,
    });
  }
  if (drill !== null && nowSec - drill.at > RESTORE_DRILL_STALE_SECONDS) {
    out.push({
      rule: 'restore_drill.failed',
      dedupeKey: `restore_drill.failed:stale:${day}`,
      message: `The last restore drill finished ${Math.floor((nowSec - drill.at) / 86_400)} days ago. It should run every week.`,
    });
  }

  return out;
}

/** Pure: the monthly size message on the first UTC day of a month, else null. */
export function monthlySizeReport(snapshot: OpsSnapshot): AlertOccurrence | null {
  const now = new Date(snapshot.nowMs);
  if (now.getUTCDate() !== 1) return null;
  const month = now.toISOString().slice(0, 7);
  return {
    rule: 'database.growth',
    dedupeKey: `growth.report:${month}`,
    message: `Monthly size report ${month}: database ${formatBytes(snapshot.databaseSizeBytes)}, stored files ${formatBytes(snapshot.fileStoreSizeBytes)}.`,
  };
}

const BYTE_UNITS = ['KiB', 'MiB', 'GiB', 'TiB'] as const;

/** `1.5 GiB`, `320.0 MiB`, `12.0 KiB`, `900 B`: one decimal, binary units. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes;
  let unit = 0;
  value /= 1024;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

export interface AlertTickResult {
  tenants: number;
  occurrences: number;
  sent: number;
  failedTenants: number;
}

interface TenantReading {
  outbox: Record<OutboxStatus, number>;
  oldestPendingSeconds: number | null;
  recentDead: { id: string; template: string; resendCount: number }[];
  fileBytes: number;
  databaseBytes: number;
}

@Injectable()
export class AlertRuleEvaluator {
  private readonly logger = new Logger(AlertRuleEvaluator.name);
  private readonly startedAtMs = Date.now();

  constructor(
    private readonly tenants: TenantRunner,
    private readonly metrics: MetricsService,
    @Inject(QUEUE_COUNTS_SOURCE) private readonly queueCounts: QueueCountsSource,
    private readonly store: AlertsStore,
    private readonly gauges: OpsGauges,
    private readonly alerts: AlertsService,
  ) {}

  /** One run over every tenant. `now` is a parameter so tests need no waiting. */
  async tick(now: Date = new Date()): Promise<AlertTickResult> {
    const nowMs = now.getTime();
    const nowSec = Math.floor(nowMs / 1000);
    const today = Math.floor(nowSec / 86_400);

    // The shared part, read once and outside any transaction.
    const queues = await this.queueCounts.read(nowMs);
    for (const q of queues) {
      this.gauges.setQueueJobs(q.queue, 'waiting', q.waiting);
      this.gauges.setQueueJobs(q.queue, 'active', q.active);
      this.gauges.setQueueJobs(q.queue, 'delayed', q.delayed);
      this.gauges.setQueueJobs(q.queue, 'failed', q.failed);
    }
    const backlogSince: Record<string, number> = {};
    try {
      for (const q of queues) {
        if (q.waiting > QUEUE_BACKLOG_THRESHOLD)
          backlogSince[q.queue] = await this.store.markSince('queue.backlog', q.queue, nowSec);
        else await this.store.clearSince('queue.backlog', q.queue);
      }
    } catch {
      this.logger.warn('alert store unavailable; queue backlog times not read');
    }
    const backupLastSuccessSeconds: Record<BackupKind, number | null> = {
      database: null,
      files: null,
    };
    for (const kind of BACKUP_KINDS) {
      const value = await this.store.backupLastSuccess(kind).catch(() => null);
      backupLastSuccessSeconds[kind] = value;
      if (value !== null) this.gauges.setBackupLastSuccess(kind, value);
    }
    let restoreDrillLast: RestoreDrillLast | null = null;
    try {
      restoreDrillLast = await this.store.restoreDrillLast();
    } catch {
      this.logger.warn('restore drill result unavailable');
    }
    const lastHeartbeatSeconds = this.metrics.lastHeartbeatSeconds;

    let occurrences = 0;
    let sent = 0;
    const outboxTotals: Record<OutboxStatus, number> = {
      pending: 0,
      sending: 0,
      sent: 0,
      dead: 0,
      cancelled: 0,
    };
    let oldestMax = 0;
    let filesTotal = 0;
    /** The database size of the last tenant read; null when no tenant was read. */
    const database: { bytes: number | null } = { bytes: null };

    const result = await this.tenants.forEachTenant(ALERTS_JOB_PREFIX, async (scope, actor) => {
      const reading = await this.tenants.runInTenant(
        scope,
        actor,
        (tx) => readTenant(tx, scope.tenantId),
        READ_ONLY,
      );

      // Size samples after the transaction, never inside it (no network call in a transaction).
      let databaseWeekAgo: number | null = null;
      let filesWeekAgo: number | null = null;
      try {
        const filesSeries = fileStoreSizeSeries(scope.tenantId);
        await this.store.recordSizeSample(DATABASE_SIZE_SERIES, today, reading.databaseBytes);
        await this.store.recordSizeSample(filesSeries, today, reading.fileBytes);
        const from = today - GROWTH_WINDOW_DAYS - 6;
        databaseWeekAgo = await this.store.sizeSampleOnOrAfter(DATABASE_SIZE_SERIES, from);
        filesWeekAgo = await this.store.sizeSampleOnOrAfter(filesSeries, from);
      } catch {
        databaseWeekAgo = null;
        filesWeekAgo = null;
      }

      const snapshot: OpsSnapshot = {
        nowMs,
        startedAtMs: this.startedAtMs,
        lastHeartbeatSeconds,
        queues,
        backlogSince,
        backupLastSuccessSeconds,
        restoreDrillLast,
        outbox: reading.outbox,
        oldestPendingSeconds: reading.oldestPendingSeconds,
        recentDead: reading.recentDead,
        databaseSizeBytes: reading.databaseBytes,
        databaseSizeBytesWeekAgo: databaseWeekAgo,
        fileStoreSizeBytes: reading.fileBytes,
        fileStoreSizeBytesWeekAgo: filesWeekAgo,
      };
      const list = evaluateRules(snapshot);
      const report = monthlySizeReport(snapshot);
      if (report !== null) list.push(report);

      for (const occurrence of list) {
        occurrences += 1;
        const { sent: ok } = await this.alerts.raise(scope, {
          ...occurrence,
          correlationId: actor.correlationId,
        });
        if (ok) sent += 1;
      }

      for (const status of OUTBOX_STATUSES) outboxTotals[status] += reading.outbox[status];
      oldestMax = Math.max(oldestMax, reading.oldestPendingSeconds ?? 0);
      filesTotal += reading.fileBytes;
      database.bytes = reading.databaseBytes;
    });

    for (const status of OUTBOX_STATUSES) this.gauges.setOutboxRows(status, outboxTotals[status]);
    this.gauges.setOutboxOldestPendingSeconds(oldestMax);
    this.gauges.setFileStoreSizeBytes(filesTotal);
    if (database.bytes !== null) this.gauges.setDatabaseSizeBytes(database.bytes);

    return {
      tenants: result.tenants,
      occurrences,
      sent,
      failedTenants: result.failed.length,
    };
  }
}

/** The tenant's part of the snapshot: five read-only statements in the caller's transaction. */
async function readTenant(tx: DbTransaction, tenantId: string): Promise<TenantReading> {
  const statuses = await tx.execute<{ status: string; n: number }>(
    sql`SELECT status, count(*)::int AS n FROM app.outbox WHERE tenant_id = ${tenantId}::uuid GROUP BY status`,
  );
  const outbox: Record<OutboxStatus, number> = {
    pending: 0,
    sending: 0,
    sent: 0,
    dead: 0,
    cancelled: 0,
  };
  for (const row of statuses.rows) {
    if ((OUTBOX_STATUSES as readonly string[]).includes(row.status))
      outbox[row.status as OutboxStatus] = Number(row.n);
  }
  const oldest = await tx.execute<{ seconds: number | null }>(
    sql`SELECT extract(epoch FROM (now() - min(created_at)))::float8 AS seconds FROM app.outbox
         WHERE tenant_id = ${tenantId}::uuid AND status IN ('pending', 'sending')`,
  );
  const seconds = oldest.rows[0]?.seconds;
  const dead = await tx.execute<{ id: string; template: string; resend_count: number }>(
    sql`SELECT id, template, resend_count FROM app.outbox
         WHERE tenant_id = ${tenantId}::uuid AND status = 'dead'
           AND next_attempt_at >= now() - make_interval(secs => ${OUTBOX_DEAD_LOOKBACK_SECONDS})
         ORDER BY next_attempt_at DESC LIMIT 20`,
  );
  const files = await tx.execute<{ bytes: string }>(
    sql`SELECT coalesce(sum(size_bytes), 0)::text AS bytes FROM app.document_versions WHERE tenant_id = ${tenantId}::uuid`,
  );
  const database = await tx.execute<{ bytes: string }>(
    sql`SELECT pg_database_size(current_database())::text AS bytes`,
  );
  return {
    outbox,
    oldestPendingSeconds: seconds === null || seconds === undefined ? null : Number(seconds),
    recentDead: dead.rows.map((r) => ({
      id: r.id,
      template: r.template,
      resendCount: Number(r.resend_count),
    })),
    fileBytes: Number(files.rows[0]?.bytes ?? 0),
    databaseBytes: Number(database.rows[0]?.bytes ?? 0),
  };
}
