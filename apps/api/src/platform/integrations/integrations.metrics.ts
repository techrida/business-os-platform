// The integration call gauge: rows in app.integration_calls by status, summed over tenants, set by each run.
// Registered on MetricsService's own registry, like NotifyMetrics.
import { INTEGRATION_CALL_STATUSES } from '@bos/contracts';
import { Injectable } from '@nestjs/common';
import { Gauge } from 'prom-client';

import { MetricsService } from '../obs/metrics.service';

@Injectable()
export class IntegrationsMetrics {
  private readonly rows: Gauge<'status'>;

  constructor(metrics: MetricsService) {
    this.rows = new Gauge({
      name: 'integration_calls_rows',
      help: 'Integration calls by status, all tenants.',
      labelNames: ['status'] as const,
      registers: [metrics.registry],
    });
  }

  /** One value per status of INTEGRATION_CALL_STATUSES; a missing status reads 0. */
  set(counts: Record<string, number>): void {
    for (const status of INTEGRATION_CALL_STATUSES) this.rows.set({ status }, counts[status] ?? 0);
  }
}
