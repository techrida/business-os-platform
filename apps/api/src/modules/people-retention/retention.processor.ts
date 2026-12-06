// The people.retention tick (worker only): every hour it runs the retention run for each entity of each tenant, for
// the current Kathmandu day. A day that already ran is skipped by RetentionService.runFor.
import { organizations } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { asc, eq } from 'drizzle-orm';

import { TenantRunner } from '../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../platform/db/tenant-sweep';
import { READ_ONLY, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { RetentionService } from './retention.service';

export const PEOPLE_RETENTION_QUEUE = 'people.retention';
export const PEOPLE_RETENTION_JOB = 'people.retention';
export const PEOPLE_RETENTION_EVERY_MS = 60 * 60_000;

/** The entities of the tenant, in a stable order. */
async function readEntities(tx: DbTransaction, scope: TxScope): Promise<{ id: string }[]> {
  return await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.tenantId, scope.tenantId))
    .orderBy(asc(organizations.id));
}

@Processor(PEOPLE_RETENTION_QUEUE)
export class PeopleRetentionProcessor extends WorkerHost {
  private readonly logger = new Logger(PeopleRetentionProcessor.name);

  constructor(
    private readonly runner: TenantRunner,
    private readonly retention: RetentionService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === PEOPLE_RETENTION_JOB) {
      await this.tick();
      return;
    }
    throw new Error(`Unknown people.retention job: ${job.name}`);
  }

  /**
   * One entity's failure is logged and does not stop the others; its day runs again on the next tick. The tenant
   * is then reported failed, so the job fails (R-80). The purge writes, so each entity's run is eagerly audited.
   */
  async tick(now: Date = new Date()): Promise<void> {
    const day = kathmanduDateString(now);
    const result = await this.runner.forEachTenant(PEOPLE_RETENTION_JOB, async (scope, actor) => {
      const entities = await this.runner.runInTenant(
        scope,
        actor,
        async (tx) => await readEntities(tx, scope),
        READ_ONLY,
      );
      const failed: string[] = [];
      for (const e of entities) {
        const entityScope = { tenantId: scope.tenantId, organizationId: e.id };
        try {
          await this.runner.runInTenant(
            entityScope,
            actor,
            async (tx) => await this.retention.runFor(tx, entityScope, day),
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(`people.retention: entity ${e.id} failed: ${message}`);
          failed.push(e.id);
        }
      }
      if (failed.length > 0)
        throw new Error(`people.retention: entities failed: ${failed.join(', ')}`);
    });
    assertSweepSucceeded(PEOPLE_RETENTION_JOB, result);
  }
}

/** Registers the hourly tick. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class PeopleRetentionScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PEOPLE_RETENTION_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      PEOPLE_RETENTION_JOB,
      { every: PEOPLE_RETENTION_EVERY_MS },
      { name: PEOPLE_RETENTION_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
