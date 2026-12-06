// Webhooks worker side (unit X-S04): fan-out and delivery jobs on the `webhooks` queue. Imported only by WorkerModule
// (lead's wire PR), so the API process never sends a webhook from a job. No controllers (R-10).
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AlertsModule } from '../alerts/alerts.module';
import { AlertsService } from '../alerts/alerts.service';
import { AuditModule } from '../audit/audit.module';
import { AuditService } from '../audit/audit.service';
import { TenantRunner } from '../db/tenant-run';
import { NotifyModule } from '../notify/notify.module';
import { NotifyService } from '../notify/notify.service';
import { type Clock, systemClock } from '../notify/outbox.drainer';
import { WEBHOOKS_QUEUE } from './webhooks.constants';
import { WebhookDrainer } from './webhooks.drainer';
import { WebhookFanout, WebhooksScheduler } from './webhooks.fanout';
import { WebhooksMetrics } from './webhooks.metrics';
import {
  WEBHOOK_CLOCK,
  WEBHOOK_OUTBOUND,
  WEBHOOK_PRODUCTION_OUTBOUND,
  type WebhookOutbound,
} from './webhooks.outbound';
import { WebhooksProcessor } from './webhooks.processor';
import { WebhookSecretBox } from './webhooks.secret';

@Module({
  imports: [
    AuditModule,
    NotifyModule,
    AlertsModule,
    BullModule.registerQueue({ name: WEBHOOKS_QUEUE }),
  ],
  providers: [
    WebhookSecretBox,
    WebhooksMetrics,
    { provide: WEBHOOK_OUTBOUND, useValue: WEBHOOK_PRODUCTION_OUTBOUND },
    { provide: WEBHOOK_CLOCK, useValue: systemClock },
    WebhookFanout,
    {
      provide: WebhookDrainer,
      inject: [
        TenantRunner,
        WEBHOOK_OUTBOUND,
        WebhookSecretBox,
        WEBHOOK_CLOCK,
        AuditService,
        WebhooksMetrics,
        NotifyService,
        AlertsService,
      ],
      useFactory: (
        tenants: TenantRunner,
        outbound: WebhookOutbound,
        secrets: WebhookSecretBox,
        clock: Clock,
        audit: AuditService,
        metrics: WebhooksMetrics,
        notify: NotifyService,
        alerts: AlertsService,
      ): WebhookDrainer =>
        new WebhookDrainer(tenants, outbound, secrets, clock, audit, metrics, notify, alerts),
    },
    WebhooksProcessor,
    WebhooksScheduler,
  ],
})
export class WebhooksWorkerModule {}
