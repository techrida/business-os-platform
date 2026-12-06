// The people.daily tick (worker only): every hour it runs the registered daily steps for each entity of each tenant,
// for the current Kathmandu day. A day that already ran is skipped by PeopleDailyService.runFor.
import { organizations } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { asc, eq } from 'drizzle-orm';

import { TenantRunner } from '../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../platform/db/tenant-sweep';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { PeopleDailyService } from './people-daily.service';

export const PEOPLE_DAILY_QUEUE = 'people.daily';
export const PEOPLE_DAILY_JOB = 'people.daily';
export const PEOPLE_DAILY_EVERY_MS = 60 * 60_000;

/** The entities of the tenant, in a stable order. */
async function readEntities(tx: DbTransaction, scope: TxScope): Promise<{ id: string }[]> {
  return await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.tenantId, scope.tenantId))
    .orderBy(asc(organizations.id));
}

@Processor(PEOPLE_DAILY_QUEUE)
export class PeopleDailyProcessor extends WorkerHost {
  private readonly logger = new Logger(PeopleDailyProcessor.name);

  constructor(
    private readonly runner: TenantRunner,
    private readonly daily: PeopleDailyService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === PEOPLE_DAILY_JOB) {
      await this.tick();
      return;
    }
    throw new Error(`Unknown people.daily job: ${job.name}`);
  }

  /**
   * One entity's failure is logged and does not stop the others; its day runs again on the next tick. The tenant
   * is then reported failed, so the job fails (R-80).
   */
  async tick(now: Date = new Date()): Promise<void> {
    const day = kathmanduDateString(now);
    const result = await this.runner.forEachTenant(PEOPLE_DAILY_JOB, async (scope, actor) => {
      const entities = await this.runner.runInTenant(
        scope,
        actor,
        async (tx) => await readEntities(tx, scope),
        { audit: 'lazy' },
      );
      const failed: string[] = [];
      for (const e of entities) {
        const entityScope = { tenantId: scope.tenantId, organizationId: e.id };
        try {
          await this.runner.runInTenant(
            entityScope,
            actor,
            async (tx) => await this.daily.runFor(tx, entityScope, day),
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(`people.daily: entity ${e.id} failed: ${message}`);
          failed.push(e.id);
        }
      }
      if (failed.length > 0) throw new Error(`people.daily: entities failed: ${failed.join(', ')}`);
    });
    assertSweepSucceeded(PEOPLE_DAILY_JOB, result);
  }
}

/** Registers the hourly tick. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class PeopleDailyScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PEOPLE_DAILY_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      PEOPLE_DAILY_JOB,
      { every: PEOPLE_DAILY_EVERY_MS },
      { name: PEOPLE_DAILY_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
