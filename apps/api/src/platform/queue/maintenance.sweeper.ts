// Maintenance queue (P7 X-C21): one BullMQ queue for timed clean-up jobs. Today it carries one job, the nightly
// sweep that deletes idempotency keys older than 7 days, tenant by tenant. Registered only by
// MaintenanceWorkerModule, which only the worker imports, so the API never consumes these jobs.
import { idempotencyKeys } from '@bos/db';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { assertSweepSucceeded } from '../db/tenant-sweep';
import {
  IDEMPOTENCY_RETENTION_BATCH,
  IDEMPOTENCY_RETENTION_DAYS,
  IDEMPOTENCY_RETENTION_JOB_PREFIX,
  IDEMPOTENCY_RETENTION_MAX_BATCHES,
  MAINTENANCE_QUEUE,
  MAINTENANCE_SWEEP_CRON,
  MAINTENANCE_SWEEP_JOB,
  MAINTENANCE_SWEEP_TZ,
} from './queue.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface MaintenanceSweepResult {
  tenants: number;
  /** Idempotency keys deleted in this run, all tenants. */
  idempotencyKeysDeleted: number;
  failed: readonly { tenantId: string; message: string }[];
  /** Tenants with no default legal entity: never visited, and not a failure (R-76). */
  missing: readonly string[];
}

/**
 * Deletes up to one batch of the tenant's keys created before `cutoff`, oldest first. The tenant is named in the
 * query (hand-scoped tenancy). The audit trigger stays on: each deleted row writes one event, response redacted.
 */
async function deleteBatch(tx: DbTransaction, tenantId: string, cutoff: Date): Promise<number> {
  const deleted = await tx
    .delete(idempotencyKeys)
    .where(
      inArray(
        idempotencyKeys.id,
        tx
          .select({ id: idempotencyKeys.id })
          .from(idempotencyKeys)
          .where(and(eq(idempotencyKeys.tenantId, tenantId), lt(idempotencyKeys.createdAt, cutoff)))
          .orderBy(asc(idempotencyKeys.createdAt))
          .limit(IDEMPOTENCY_RETENTION_BATCH),
      ),
    )
    .returning({ id: idempotencyKeys.id });
  return deleted.length;
}

@Injectable()
export class MaintenanceSweeper {
  private readonly logger = new Logger(MaintenanceSweeper.name);

  constructor(private readonly tenants: TenantRunner) {}

  /** One run: for every tenant, delete idempotency keys created before `now` minus 7 days. */
  async sweep(now: Date = new Date()): Promise<MaintenanceSweepResult> {
    const cutoff = new Date(now.getTime() - IDEMPOTENCY_RETENTION_DAYS * DAY_MS);
    let deleted = 0;
    const result = await this.tenants.forEachTenant(
      IDEMPOTENCY_RETENTION_JOB_PREFIX,
      async (scope, actor) => {
        // One transaction per batch: a single one would hold the tenant's audit lock for the whole run.
        for (let batch = 1; batch <= IDEMPOTENCY_RETENTION_MAX_BATCHES; batch += 1) {
          const n = await this.tenants.runInTenant(scope, actor, (tx) =>
            deleteBatch(tx, scope.tenantId, cutoff),
          );
          deleted += n;
          if (n < IDEMPOTENCY_RETENTION_BATCH) break;
        }
      },
    );
    this.logger.log(
      `maintenance sweep: tenants=${result.tenants} idempotency_keys_deleted=${deleted} failed=${result.failed.length} missing=${result.missing.length}`,
    );
    return {
      tenants: result.tenants,
      idempotencyKeysDeleted: deleted,
      failed: result.failed,
      missing: result.missing,
    };
  }
}

@Processor(MAINTENANCE_QUEUE)
export class MaintenanceProcessor extends WorkerHost {
  constructor(private readonly sweeper: MaintenanceSweeper) {
    super();
  }

  async process(job: Job): Promise<MaintenanceSweepResult> {
    if (job.name === MAINTENANCE_SWEEP_JOB) {
      const result = await this.sweeper.sweep();
      assertSweepSucceeded(MAINTENANCE_SWEEP_JOB, result);
      return result;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    return Promise.reject(new Error(`Unknown maintenance job: ${job.name}`));
  }
}

/** Registers the nightly sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class MaintenanceScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(MAINTENANCE_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      MAINTENANCE_SWEEP_JOB,
      { pattern: MAINTENANCE_SWEEP_CRON, tz: MAINTENANCE_SWEEP_TZ },
      { name: MAINTENANCE_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
