import { z } from 'zod';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { organizations, postingRuns, scoped } from '@bos/db';

import { TenantRunner } from '../../../platform/db/db.module';
import { READ_ONLY, type TxScope } from '../../../platform/db/tx';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import {
  GL_REBUILD_ACTOR_JOB,
  GL_REBUILD_QUEUE,
  GL_REBUILD_RESUME_EVERY_MS,
  GL_REBUILD_RESUME_JOB,
  GL_REBUILD_RUN_JOB,
} from './gl-rebuild.constants';
import { GlRebuildService } from './gl-rebuild.service';

export const GlRebuildJobSchema = z.strictObject({
  tenantId: z.guid(),
  organizationId: z.guid(),
  postingRunId: z.guid(),
});

@Processor(GL_REBUILD_QUEUE)
export class GlRebuildProcessor extends WorkerHost {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly rebuild: GlRebuildService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === GL_REBUILD_RESUME_JOB) {
      await this.resume();
      return;
    }
    if (job.name !== GL_REBUILD_RUN_JOB) throw new Error(`Unknown gl rebuild job: ${job.name}`);
    const data = GlRebuildJobSchema.parse(job.data);
    const scope: TxScope = { tenantId: data.tenantId, organizationId: data.organizationId };
    try {
      await this.rebuild.run(scope, data.postingRunId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const maxAttempts = job.opts.attempts ?? 1;
      if (job.attemptsMade + 1 >= maxAttempts) {
        await this.rebuild.markFailed(scope, data.postingRunId, message);
        return;
      }
      throw error;
    }
  }

  async resume(): Promise<void> {
    const result = await this.tenants.forEachTenant(GL_REBUILD_ACTOR_JOB, async (scope, actor) => {
      const organizationsForTenant = await this.tenants.runInTenant(
        scope,
        actor,
        (tx) =>
          tx
            .select({ id: organizations.id })
            .from(organizations)
            .where(eq(organizations.tenantId, scope.tenantId)),
        READ_ONLY,
      );
      for (const { id: organizationId } of organizationsForTenant) {
        const entity = { tenantId: scope.tenantId, organizationId };
        const [run] = await this.tenants.runInTenant(
          entity,
          actor,
          (tx) =>
            tx
              .select({ id: postingRuns.id })
              .from(postingRuns)
              .where(scoped(entity).where(postingRuns, eq(postingRuns.status, 'running')))
              .limit(1),
          READ_ONLY,
        );
        if (run) await this.rebuild.enqueue(entity, run.id);
      }
    });
    assertSweepSucceeded(GL_REBUILD_RESUME_JOB, result);
  }
}

@Injectable()
export class GlRebuildScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(GL_REBUILD_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      GL_REBUILD_RESUME_JOB,
      { every: GL_REBUILD_RESUME_EVERY_MS },
      { name: GL_REBUILD_RESUME_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
