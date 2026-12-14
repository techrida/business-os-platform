import { organizations } from '@bos/db';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { asc, eq } from 'drizzle-orm';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { READ_ONLY, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { ATTENDANCE_CALC_BATCH, ATTENDANCE_CALC_MAX_BATCHES } from './attendance-days.rules';
import { AttendanceDaysService } from './attendance-days.service';

export const ATTENDANCE_CALC_QUEUE = 'people.attendance.calc';
export const ATTENDANCE_CALC_JOB = 'people.attendance.calc';
export const ATTENDANCE_CALC_EVERY_MS = 15 * 60_000;

async function readEntities(tx: DbTransaction, scope: TxScope): Promise<{ id: string }[]> {
  return await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.tenantId, scope.tenantId))
    .orderBy(asc(organizations.id));
}

@Processor(ATTENDANCE_CALC_QUEUE)
export class AttendanceCalcProcessor extends WorkerHost {
  private readonly logger = new Logger(AttendanceCalcProcessor.name);

  constructor(
    private readonly runner: TenantRunner,
    private readonly days: AttendanceDaysService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== ATTENDANCE_CALC_JOB)
      throw new Error(`Unknown people.attendance.calc job: ${job.name}`);
    await this.tick();
  }

  async tick(now: Date = new Date()): Promise<void> {
    await this.runner.forEachTenant(ATTENDANCE_CALC_JOB, async (scope, actor) => {
      const entities = await this.runner.runInTenant(
        scope,
        actor,
        async (tx) => await readEntities(tx, scope),
        READ_ONLY,
      );
      for (const entity of entities) {
        const entityScope = { tenantId: scope.tenantId, organizationId: entity.id };
        try {
          await this.runner.runInTenant(
            entityScope,
            actor,
            async (tx) => await this.days.ensureRecentDays(tx, entityScope, now),
          );
          for (let batch = 0; batch < ATTENDANCE_CALC_MAX_BATCHES; batch += 1) {
            const count = await this.runner.runInTenant(
              entityScope,
              actor,
              async (tx) => await this.days.drainBatch(tx, entityScope, now),
            );
            if (count < ATTENDANCE_CALC_BATCH) break;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(`people.attendance.calc: entity ${entity.id} failed: ${message}`);
        }
      }
    });
  }
}

@Injectable()
export class AttendanceCalcScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(ATTENDANCE_CALC_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      ATTENDANCE_CALC_JOB,
      { every: ATTENDANCE_CALC_EVERY_MS },
      { name: ATTENDANCE_CALC_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
