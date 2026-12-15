import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Queue } from 'bullmq';

import { AlertsService } from '../alerts/alerts.service';
import { AuditNewestFirstTooLargeError, AuditService } from '../audit/audit.service';
import { TenantRunner } from '../db/tenant-run';
import { READ_ONLY, type TxScope } from '../db/tx';
import { STORAGE_ADAPTER, type StorageAdapter } from '../documents/storage.adapter';
import {
  checkErrorMessage,
  invariantMessage,
  readAllocationCapBreaks,
  readKeptCleanVersions,
  readNumberingGaps,
  knownVersionIds,
  stillKeptClean,
  type InvariantCheck,
  type InvariantFinding,
} from './invariants.checks';
import {
  INVARIANTS_JOB_PREFIX,
  INVARIANTS_NIGHTLY_CRON,
  INVARIANTS_NIGHTLY_JOB,
  INVARIANTS_NIGHTLY_TZ,
  SYSTEM_QUEUE,
} from './queue.constants';
import { previousUtcMonth } from '../audit/seal.processor';

export interface InvariantsRunResult {
  tenants: number;
  /** Findings over all tenants. */
  findings: number;
  /** Checks that threw, over all tenants. */
  errors: number;
  /** Anchors Discord accepted. */
  anchorsSent: number;
  failedTenants: number;
}

/** The chain tip of one tenant, or null when the tenant has no audit entry this month. */
export interface ChainTip {
  /** 'YYYY-MM' */
  month: string;
  seq: number;
  /** Lowercase hex of the SHA-256. */
  hash: string;
}

@Injectable()
export class InvariantsRunner {
  private readonly logger = new Logger(InvariantsRunner.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly audit: AuditService,
    private readonly alerts: AlertsService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  /** One run over every tenant. `now` is a parameter so tests fix the day. */
  async run(now = new Date()): Promise<InvariantsRunResult> {
    const day = now.toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const previousMonth = previousUtcMonth(now).slice(0, 7);
    let findings = 0;
    let errors = 0;
    let anchorsSent = 0;

    const result = await this.tenants.forEachTenant(
      INVARIANTS_JOB_PREFIX,
      async (scope, actor) => {
        const found: InvariantFinding[] = [];
        const failed: { check: InvariantCheck; error: unknown }[] = [];
        let databaseChecks:
          | {
              gaps: InvariantFinding | null;
              caps: InvariantFinding | null;
              kept: { id: string; storageKey: string }[];
            }
          | undefined;

        try {
          databaseChecks = await this.tenants.runInTenant(
            scope,
            actor,
            async (tx) => ({
              gaps: await readNumberingGaps(tx, scope.tenantId),
              caps: await readAllocationCapBreaks(tx, scope.tenantId),
              kept: await readKeptCleanVersions(tx, scope.tenantId),
            }),
            READ_ONLY,
          );
          if (databaseChecks.gaps) found.push(databaseChecks.gaps);
          if (databaseChecks.caps) found.push(databaseChecks.caps);
        } catch (error) {
          for (const check of [
            'numbering.gap',
            'allocation.cap',
            'files.missing',
            'files.stray',
          ] as const) {
            failed.push({ check, error });
            this.warnCheck(check, scope.tenantId, error);
          }
        }

        try {
          for (const checkedMonth of [previousMonth, month]) {
            const verification = await this.audit.verifyChain(scope.tenantId, checkedMonth);
            if (!verification.ok) {
              found.push({
                check: 'audit.chain',
                count: 1,
                detail: `${checkedMonth}: ${verification.reason ?? 'unknown'} at entry ${verification.firstBadSeq ?? 0}`,
              });
            }
          }
        } catch (error) {
          failed.push({ check: 'audit.chain', error });
          this.warnCheck('audit.chain', scope.tenantId, error);
        }

        if (databaseChecks) {
          try {
            const missing: { id: string; storageKey: string }[] = [];
            for (const row of databaseChecks.kept) {
              if (!(await this.storage.hasClean(row.storageKey))) missing.push(row);
            }
            if (missing.length > 0) {
              const confirmed = await this.tenants.runInTenant(
                scope,
                actor,
                (tx) =>
                  stillKeptClean(
                    tx,
                    scope.tenantId,
                    missing.map((row) => row.id),
                  ),
                READ_ONLY,
              );
              if (confirmed.length > 0) {
                found.push({
                  check: 'files.missing',
                  count: confirmed.length,
                  detail: confirmed[0] ?? '',
                });
              }
            }
          } catch (error) {
            failed.push({ check: 'files.missing', error });
            this.warnCheck('files.missing', scope.tenantId, error);
          }

          try {
            const names = await this.storage.listCleanNames(scope.tenantId);
            const known = await this.tenants.runInTenant(
              scope,
              actor,
              (tx) => knownVersionIds(tx, scope.tenantId, names),
              READ_ONLY,
            );
            const stray = names.filter((name) => !known.has(name)).sort();
            if (stray.length > 0) {
              found.push({ check: 'files.stray', count: stray.length, detail: stray[0] ?? '' });
            }
          } catch (error) {
            failed.push({ check: 'files.stray', error });
            this.warnCheck('files.stray', scope.tenantId, error);
          }
        }

        for (const finding of found) {
          await this.alerts.raise(scope, {
            rule: 'invariants.failed',
            message: invariantMessage(finding),
            dedupeKey: `invariants.failed:${finding.check}:${day}`,
            correlationId: actor.correlationId,
          });
          findings += 1;
        }
        for (const failure of failed) {
          await this.alerts.raise(scope, {
            rule: 'invariants.failed',
            message: checkErrorMessage(failure.check, failure.error),
            dedupeKey: `invariants.failed:${failure.check}:error:${day}`,
            correlationId: actor.correlationId,
          });
          errors += 1;
        }

        try {
          const tip = await this.chainTip(scope, now);
          if (tip === null) {
            this.logger.log(
              `invariants: no audit entry this month for tenant ${scope.tenantId}; no anchor sent`,
            );
            return;
          }
          const { sent } = await this.alerts.raise(scope, {
            rule: 'audit.anchor',
            message: `Audit anchor ${day}: chain ${tip.month}, entry ${tip.seq}, hash ${tip.hash}.`,
            dedupeKey: `audit.anchor:${day}`,
            correlationId: actor.correlationId,
          });
          if (sent) anchorsSent += 1;
          else {
            this.logger.warn(
              `invariants: audit anchor for tenant ${scope.tenantId} was not sent (no webhook, muted, or already sent today)`,
            );
          }
        } catch (error) {
          this.logger.warn(
            `invariants: audit anchor could not be built for tenant ${scope.tenantId}: ${errorName(error)}`,
          );
        }
      },
    );

    const failedTenants = result.failed.length;
    this.logger.log(
      `invariants nightly: tenants=${result.tenants} findings=${findings} errors=${errors} anchors_sent=${anchorsSent} failed_tenants=${failedTenants}`,
    );
    if (failedTenants > 0) throw new Error(`invariants nightly failed for ${failedTenants} tenants`);
    return { tenants: result.tenants, findings, errors, anchorsSent, failedTenants: 0 };
  }

  /** The newest audit entry of the tenant in the UTC month of `now`. */
  async chainTip(scope: TxScope, now: Date): Promise<ChainTip | null> {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const query = { order: 'desc' as const, limit: 1, tenantWide: true, from: monthStart };
    let events: Awaited<ReturnType<AuditService['list']>>;
    try {
      events = await this.audit.list(scope, query);
    } catch (error) {
      if (!(error instanceof AuditNewestFirstTooLargeError)) throw error;
      events = await this.audit.list(scope, {
        ...query,
        from: new Date(now.getTime() - 24 * 60 * 60 * 1000),
      });
    }
    const event = events[0];
    if (!event) return null;
    return { month: event.chainMonth.slice(0, 7), seq: event.seq, hash: event.hash };
  }

  private warnCheck(check: InvariantCheck, tenantId: string, error: unknown): void {
    this.logger.warn(`invariants: ${check} could not run for tenant ${tenantId}: ${errorName(error)}`);
  }
}

/** Registers the nightly job on SYSTEM_QUEUE. upsertJobScheduler is idempotent. */
@Injectable()
export class InvariantsScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(SYSTEM_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      INVARIANTS_NIGHTLY_JOB,
      { pattern: INVARIANTS_NIGHTLY_CRON, tz: INVARIANTS_NIGHTLY_TZ },
      { name: INVARIANTS_NIGHTLY_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
