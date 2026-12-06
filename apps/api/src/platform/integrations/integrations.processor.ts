// The BullMQ side of the adapter frame: one repeating job that runs every tenant's due calls.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { TenantRunner } from '../db/tenant-run';
import { IntegrationCallRunner } from './call-runner';
import {
  INTEGRATIONS_CALL_JOB,
  INTEGRATIONS_EVERY_MS,
  INTEGRATIONS_QUEUE,
} from './integrations.constants';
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

  async process(job: Job): Promise<void> {
    if (job.name !== INTEGRATIONS_CALL_JOB) {
      throw new Error(`Unknown integrations job: ${job.name}`);
    }
    const totals = { queued: 0, running: 0, succeeded: 0, dead: 0 };
    const result = await this.tenants.forEachTenant(INTEGRATIONS_CALL_JOB, async (scope) => {
      const r = await this.runner.runTenant(scope);
      for (const status of Object.keys(totals) as (keyof typeof totals)[]) {
        totals[status] += r.counts[status];
      }
    });
    this.metrics.set(totals);
    // The text of X-T05's assertSweepSucceeded; this unit does not depend on X-T05, so it does not import it.
    if (result.failed.length > 0) {
      throw new Error(
        `${INTEGRATIONS_CALL_JOB}: ${result.failed.length} of ${result.tenants} tenant(s) failed: ${result.failed
          .map((f) => `${f.tenantId}: ${f.message}`)
          .join('; ')}`,
      );
    }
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
