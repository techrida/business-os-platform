// The webhook delivery gauge (unit X-S04): rows in app.webhook_deliveries by status, summed over tenants, set by each
// drain pass. Registered on MetricsService's own registry, like NotifyMetrics.
import type { WebhookDeliveryStatus } from '@bos/contracts';
import { Injectable } from '@nestjs/common';
import { Gauge } from 'prom-client';

import { MetricsService } from '../obs/metrics.service';
import type { WebhookRowsMetric } from './webhooks.drainer';

@Injectable()
export class WebhooksMetrics implements WebhookRowsMetric {
  private readonly rows: Gauge<'status'>;

  constructor(metrics: MetricsService) {
    this.rows = new Gauge({
      name: 'webhook_deliveries_rows',
      help: 'Rows in app.webhook_deliveries, by status, summed over tenants.',
      labelNames: ['status'] as const,
      registers: [metrics.registry],
    });
  }

  setRows(status: WebhookDeliveryStatus, value: number): void {
    this.rows.set({ status }, value);
  }
}
