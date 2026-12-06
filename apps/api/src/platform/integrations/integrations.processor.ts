// The BullMQ side of the adapter frame: one repeating job that runs every tenant's due calls.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { TenantRunner } from '../db/tenant-run';
import { IntegrationCallRunner } from './call-runner';
import { INTEGRATIONS_CALL_JOB, INTEGRATIONS_EVERY_MS, INTEGRATIONS_QUEUE } from './integrations.constants';
import { IntegrationsMetrics } from './integrations.metrics';

@Processor(INTEGRATIONS_QUEUE)
export class IntegrationsProcessor extends WorkerHost {
  constructor(
    private readonly runner: IntegrationCallRunner,
    private readonly metrics: IntegrationsMetrics,
    private readonly tenants: TenantRunner,
  ) {
    super();
  }

  process(_job: Job): Promise<void> {
    throw new Error('not implemented');
  }
}

/** Registers the job. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class IntegrationsScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(INTEGRATIONS_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      INTEGRATIONS_CALL_JOB,
      { every: INTEGRATIONS_EVERY_MS },
      { name: INTEGRATIONS_CALL_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
