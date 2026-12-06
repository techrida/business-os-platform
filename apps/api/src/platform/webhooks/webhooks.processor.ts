// The BullMQ side of webhooks (unit X-S04): one queue, two repeating jobs (fan-out and deliver). Worker concurrency
// is 1, so a fan-out and a drain of one worker never overlap.
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { WEBHOOKS_QUEUE } from './webhooks.constants';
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

  process(job: Job): Promise<void> {
    void job;
    void this.logger;
    void this.fanout;
    void this.drainer;
    throw new Error('not implemented');
  }
}
