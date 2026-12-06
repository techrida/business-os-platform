// Webhooks HTTP side (unit X-S04): routes and service. Registered in AppModule by the lead's wire PR.
import { Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { systemClock } from '../notify/outbox.drainer';
import { WebhooksCaller } from './webhooks.caller';
import { WebhooksController } from './webhooks.controller';
import { WEBHOOK_CLOCK, WEBHOOK_OUTBOUND, WEBHOOK_PRODUCTION_OUTBOUND } from './webhooks.outbound';
import { WebhookSecretBox } from './webhooks.secret';
import { WebhooksService } from './webhooks.service';

@Module({
  imports: [AuditModule],
  controllers: [WebhooksController],
  providers: [
    WebhooksService,
    WebhooksCaller,
    WebhookSecretBox,
    { provide: WEBHOOK_OUTBOUND, useValue: WEBHOOK_PRODUCTION_OUTBOUND },
    { provide: WEBHOOK_CLOCK, useValue: systemClock },
  ],
})
export class WebhooksModule {}
