// The webhook delivery gauge (unit X-S04): rows in app.webhook_deliveries by status, summed over tenants, set by each
// drain pass. Registered on MetricsService's own registry, like NotifyMetrics.
import type { WebhookDeliveryStatus } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import { MetricsService } from '../obs/metrics.service';
import type { WebhookRowsMetric } from './webhooks.drainer';

@Injectable()
export class WebhooksMetrics implements WebhookRowsMetric {
  constructor(metrics: MetricsService) {
    void metrics;
  }

  setRows(status: WebhookDeliveryStatus, value: number): void {
    void status;
    void value;
    throw new Error('not implemented');
  }
}
