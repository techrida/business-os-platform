// The monthly audit seal job (k-audit). Serves the NFR "every change is audited, and the trail is
// tamper-evident" (ADR 0020): once a UTC month has closed, each tenant's chain for that month is verified
// and its tail (last seq + last hash) is written to audit.chain_seals by the SECURITY DEFINER function
// audit.seal(). bos_app has no right on chain_seals, so the function is the only way in.
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { tenants } from '@bos/db';
import { type Job, Queue } from 'bullmq';
import { sql } from 'drizzle-orm';

import { SYSTEM_DB, type SystemDb } from '../db/system-db';
import { TenantRunner } from '../db/tenant-run';

export const AUDIT_QUEUE = 'audit';
export const AUDIT_SEAL_JOB = 'audit.seal';
export const AUDIT_SEAL_SCHEDULER_ID = 'audit.seal.monthly';
/**
 * 06:00 Kathmandu on the 1st. The plan said 02:00, but that is 20:15 UTC on the last day of the
 * month, while audit chain months are UTC: the month would still be open and the job would seal the
 * one before it, a month late. 06:00 Kathmandu is 00:15 UTC on the 1st, just after the UTC month closes.
 */
export const AUDIT_SEAL_PATTERN = '0 6 1 * *';
export const AUDIT_SEAL_TZ = 'Asia/Kathmandu';

/**
 * The first day ('YYYY-MM-01') of the UTC month before the one `now` falls in. Chains are cut on UTC
 * months (append() computes chain_month in UTC), so the job must count months the same way, whatever
 * time zone the schedule fires in.
 */
export function previousUtcMonth(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 10);
}

export interface SealRunResult {
  month: string;
  tenants: number;
  sealed: number;
  alreadySealed: number;
}

/**
 * Seals the previous UTC month for every tenant (one with no rows in the month counts as already sealed).
 * One tenant's failure (a broken chain, a tenant without a default entity) never stops the others: failures
 * are collected and the job fails at the end, so BullMQ records it as failed. There is no automatic retry
 * (attempts defaults to 1) and no catch-up (next month's run seals only its own previous month), so an
 * operator re-runs it. A re-run is safe because audit.seal() inserts with ON CONFLICT DO NOTHING: tenants
 * already sealed just report sealed=false.
 */
@Processor(AUDIT_QUEUE)
export class SealProcessor extends WorkerHost {
  private readonly logger = new Logger(SealProcessor.name);

  constructor(
    private readonly tenants: TenantRunner,
    // Every tenant id, read past row-level security: a tenant forEachTenant cannot visit must still fail the job.
    @Inject(SYSTEM_DB) private readonly systemDb: SystemDb,
  ) {
    super();
  }

  async process(job: Job): Promise<SealRunResult> {
    if (job.name !== AUDIT_SEAL_JOB) {
      // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
      throw new Error(`Unknown audit job: ${job.name}`);
    }
    const month = previousUtcMonth(new Date());
    let sealed = 0;
    let alreadySealed = 0;
    // Read before the sweep: a tenant created mid-run is then visited but never reported missing.
    const all = await this.systemDb.select({ id: tenants.id }).from(tenants);
    const visited = new Set<string>();

    const result = await this.tenants.forEachTenant('audit-seal', async (scope, actor) => {
      visited.add(scope.tenantId);
      // Sealing hashes a whole month of the tenant's chain: slow on purpose, so 2 minutes, not the 15 s default.
      // (Under the worker pool's 125 s client-side query_timeout, see TxOptions.statementTimeoutMs.)
      const r = await this.tenants.runInTenant(
        scope,
        actor,
        (tx) =>
          tx.execute<{ sealed: boolean; last_seq: string | null }>(
            sql`SELECT sealed, last_seq FROM audit.seal(${scope.tenantId}::uuid, ${month}::date)`,
          ),
        { statementTimeoutMs: 120_000 },
      );
      if (r.rows[0]?.sealed === true) sealed += 1;
      else alreadySealed += 1;
    });

    // forEachTenant visits only tenants with a default entity; any other tenant's month would stay unsealed silently.
    const missing = all
      .filter((t) => !visited.has(t.id))
      .map((t) => ({ tenantId: t.id, message: 'tenant has no default entity' }));
    const failed = [...result.failed, ...missing];
    const count = result.tenants + missing.length;
    this.logger.log(
      `audit seal ${month}: ${count} tenant(s), ${sealed} sealed, ${alreadySealed} already sealed or empty, ${failed.length} failed`,
    );
    if (failed.length > 0) {
      throw new Error(
        `audit seal ${month}: ${failed.length} of ${count} tenant(s) failed: ${failed.map((f) => `${f.tenantId}: ${f.message}`).join('; ')}`,
      );
    }
    return { month, tenants: count, sealed, alreadySealed };
  }
}

/**
 * Registers the monthly seal at startup. `upsertJobScheduler` is idempotent: restarting the worker (or
 * running two) updates the one schedule instead of stacking duplicates.
 */
@Injectable()
export class SealScheduler implements OnModuleInit {
  constructor(@InjectQueue(AUDIT_QUEUE) private readonly queue: Queue) {}

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      AUDIT_SEAL_SCHEDULER_ID,
      { pattern: AUDIT_SEAL_PATTERN, tz: AUDIT_SEAL_TZ },
      { name: AUDIT_SEAL_JOB, opts: { removeOnComplete: 12, removeOnFail: 24 } },
    );
  }
}
