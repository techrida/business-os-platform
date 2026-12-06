// The eight operator alert rules. evaluateRules is pure (no clock, no I/O): the tick builds a snapshot of the system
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
import { AlertsStore, DATABASE_SIZE_SERIES, fileStoreSizeSeries } from './alerts.store';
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
export const GROWTH_WINDOW_DAYS = 7;
export const GROWTH_RATIO = 1.2;
/** Growth is not judged below this size a week ago: a small base grows 20% from a few uploads. */
export const GROWTH_MIN_BASE_BYTES = 104_857_600;

export interface AlertOccurrence {
  rule: AlertRule;
  message: string;
  dedupeKey: string;
}

type OutboxStatus = 'pending' | 'sending' | 'sent' | 'dead';
const OUTBOX_STATUSES: readonly OutboxStatus[] = ['pending', 'sending', 'sent', 'dead'];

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

/** Pure: the occurrences the 8 rules find in one snapshot. No clock, no I/O. */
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
  tick(_now: Date = new Date()): Promise<AlertTickResult> {
    throw new Error('not implemented');
  }
}

/** The tenant's part of the snapshot: five read-only statements in the caller's transaction. */
async function readTenant(tx: DbTransaction, tenantId: string): Promise<TenantReading> {
  const statuses = await tx.execute<{ status: string; n: number }>(
    sql`SELECT status, count(*)::int AS n FROM app.outbox WHERE tenant_id = ${tenantId}::uuid GROUP BY status`,
  );
  const outbox: Record<OutboxStatus, number> = { pending: 0, sending: 0, sent: 0, dead: 0 };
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
