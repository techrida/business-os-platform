import { z } from 'zod';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { TenantRunner } from '../../../platform/db/db.module';
import { GL_REBUILD_ACTOR_JOB, GL_REBUILD_QUEUE, GL_REBUILD_RESUME_EVERY_MS, GL_REBUILD_RESUME_JOB } from './gl-rebuild.constants';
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

  process(job: Job): Promise<void> {
    throw new Error('not implemented');
  }

  resume(): Promise<void> {
    throw new Error('not implemented');
  }
}

@Injectable()
export class GlRebuildScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(GL_REBUILD_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    throw new Error('not implemented');
  }
}
