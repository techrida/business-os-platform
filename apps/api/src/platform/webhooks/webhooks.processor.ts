// The BullMQ side of webhooks (unit X-S04): one queue, two repeating jobs (fan-out and deliver). Worker concurrency
// is 1, so a fan-out and a drain of one worker never overlap.
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { WEBHOOKS_DELIVER_JOB, WEBHOOKS_FANOUT_JOB, WEBHOOKS_QUEUE } from './webhooks.constants';
import { WebhookDrainer } from './webhooks.drainer';
import { WebhookFanout } from './webhooks.fanout';

@Processor(WEBHOOKS_QUEUE)
export class WebhooksProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhooksProcessor.name);

  constructor(
    private readonly fanout: WebhookFanout,
    private readonly drainer: WebhookDrainer,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === WEBHOOKS_FANOUT_JOB) {
      await this.fanout.sweep();
      return;
    }
    if (job.name === WEBHOOKS_DELIVER_JOB) {
      const r = await this.drainer.drainOnce();
      if (r.claimed > 0 || r.dead > 0) {
        this.logger.log(
          `webhooks drain: claimed ${r.claimed}, delivered ${r.delivered}, failed ${r.failed}, dead ${r.dead}, switched off ${r.disabled}`,
        );
      }
      return;
    }
    throw new Error(`Unknown webhooks job: ${job.name}`);
  }
}
