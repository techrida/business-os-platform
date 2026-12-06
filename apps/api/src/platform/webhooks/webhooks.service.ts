// Webhooks (unit X-S04): add, change, test, delete webhooks and read and replay their deliveries. Every read and write
// runs in withTx on the caller's entity (both tables carry the tenant policy); the guard's name lookup and the test
// post run between transactions, never inside one.
import type {
  CreateWebhookBody,
  ListWebhookDeliveriesQuery,
  UpdateWebhookBody,
  WebhookCreatedDto,
  WebhookDeliveryDto,
  WebhookSubscriptionDto,
  WebhookTestResultDto,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { DB, type Db } from '../db/db.module';
import type { Clock } from '../notify/outbox.drainer';
import { WebhooksCaller } from './webhooks.caller';
import { WEBHOOK_CLOCK, WEBHOOK_OUTBOUND, type WebhookOutbound } from './webhooks.outbound';
import { WebhookSecretBox } from './webhooks.secret';

@Injectable()
export class WebhooksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WebhooksCaller,
    private readonly audit: AuditService,
    private readonly secrets: WebhookSecretBox,
    @Inject(WEBHOOK_OUTBOUND) private readonly outbound: WebhookOutbound,
    @Inject(WEBHOOK_CLOCK) private readonly clock: Clock,
  ) {}

  list(): Promise<WebhookSubscriptionDto[]> {
    throw new Error('not implemented');
  }

  create(body: CreateWebhookBody): Promise<WebhookCreatedDto> {
    void body;
    throw new Error('not implemented');
  }

  update(
    id: string,
    body: UpdateWebhookBody,
    idempotencyKey: string,
  ): Promise<WebhookSubscriptionDto> {
    void id;
    void body;
    void idempotencyKey;
    throw new Error('not implemented');
  }

  remove(id: string, idempotencyKey: string): Promise<void> {
    void id;
    void idempotencyKey;
    throw new Error('not implemented');
  }

  sendTest(id: string): Promise<WebhookTestResultDto> {
    void id;
    throw new Error('not implemented');
  }

  listDeliveries(
    subscriptionId: string,
    query: ListWebhookDeliveriesQuery,
  ): Promise<{ items: WebhookDeliveryDto[]; total: number }> {
    void subscriptionId;
    void query;
    void this.db;
    void this.caller;
    void this.audit;
    void this.secrets;
    void this.outbound;
    void this.clock;
    throw new Error('not implemented');
  }

  replay(deliveryId: string, idempotencyKey: string): Promise<WebhookDeliveryDto> {
    void deliveryId;
    void idempotencyKey;
    throw new Error('not implemented');
  }
}
