// The webhook delivery drainer (unit X-S04): a copy of the email outbox drainer (outbox.drainer.ts), run per tenant
// through TenantRunner because app.webhook_deliveries carries the tenant policy. Claim with FOR UPDATE SKIP LOCKED in
// a short transaction, send outside any transaction, settle each row under its claim guard.
import type { WebhookDeliveryStatus } from '@bos/contracts';
import { Logger } from '@nestjs/common';

import type { AuditService } from '../audit/audit.service';
import type { TenantRunner } from '../db/tenant-run';
import type { DbTransaction, TxScope } from '../db/tx';
import type { Clock } from '../notify/outbox.drainer';
import type { WebhookOutbound } from './webhooks.outbound';
import type { WebhookSecretBox } from './webhooks.secret';

/** The part of NotifyService the drainer uses; NotifyService is assignable to it (pattern outbox.drainer.ts). */
export interface WebhookNotifier {
  notifyRole(
    tx: DbTransaction,
    role: 'founder',
    n: { title: string; body: string; link: string; dedupeKey: string },
  ): Promise<void>;
}

/** The part of AlertsService the drainer uses. */
export interface WebhookAlerter {
  raise(
    scope: TxScope,
    alert: { rule: 'webhooks.dead'; message: string; dedupeKey: string; correlationId?: string },
  ): Promise<{ sent: boolean }>;
}

export interface WebhookRowsMetric {
  setRows(status: WebhookDeliveryStatus, value: number): void;
}

export interface WebhookDrainResult {
  tenants: number;
  failedTenants: number;
  claimed: number;
  delivered: number;
  /** Attempts that failed, including the ones that turned the row dead. */
  failed: number;
  dead: number;
  /** Webhooks switched off in this pass. */
  disabled: number;
}

export class WebhookDrainer {
  private readonly logger = new Logger(WebhookDrainer.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly outbound: WebhookOutbound,
    private readonly secrets: WebhookSecretBox,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly metrics: WebhookRowsMetric,
    private readonly notify: WebhookNotifier,
    private readonly alerts: WebhookAlerter,
  ) {}

  drainOnce(): Promise<WebhookDrainResult> {
    void this.logger;
    void this.tenants;
    void this.outbound;
    void this.secrets;
    void this.clock;
    void this.audit;
    void this.metrics;
    void this.notify;
    void this.alerts;
    throw new Error('not implemented');
  }
}
