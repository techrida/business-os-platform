// The webhook fan-out (unit X-S04): turns new app.domain_events rows into one app.webhook_deliveries row per matching
// active webhook of the same tenant and entity. Runs per tenant (both tables carry the tenant policy).
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';

import { TenantRunner } from '../db/tenant-run';
import type { Clock } from '../notify/outbox.drainer';
import { WEBHOOKS_QUEUE } from './webhooks.constants';
import { WEBHOOK_CLOCK } from './webhooks.outbound';

export interface WebhookFanoutResult {
  tenants: number;
  failedTenants: number;
  created: number;
}

@Injectable()
export class WebhookFanout {
  private readonly logger = new Logger(WebhookFanout.name);

  constructor(
    private readonly tenants: TenantRunner,
    @Inject(WEBHOOK_CLOCK) private readonly clock: Clock,
  ) {}

  sweep(now: Date = this.clock()): Promise<WebhookFanoutResult> {
    void now;
    void this.tenants;
    void this.logger;
    throw new Error('not implemented');
  }
}

/** Registers the two repeating jobs at startup. `upsertJobScheduler` is idempotent across restarts. */
@Injectable()
export class WebhooksScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(WEBHOOKS_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    void this.queue;
    throw new Error('not implemented');
  }
}
