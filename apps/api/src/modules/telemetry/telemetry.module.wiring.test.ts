import 'reflect-metadata';

import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';

import { AlertsMetrics } from '../../platform/alerts/alerts.metrics';
import { AlertsService } from '../../platform/alerts/alerts.service';
import { AlertsStore } from '../../platform/alerts/alerts.store';
import { TenantRunner } from '../../platform/db/tenant-run';
import { ServerErrorWatch } from '../../platform/obs/server-errors';
import { MetricsService } from '../../platform/obs/metrics.service';
import { TelemetryModule } from './telemetry.module';

const scope = { tenantId: 'tenant-a', organizationId: 'org-a' };
const tenants = {
  forEachTenant: vi.fn(async (_job: string, fn: (tenantScope: typeof scope) => Promise<void>) => {
    await fn(scope);
    return { tenants: 1, failed: [] };
  }),
};
const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };

@Global()
@Module({
  providers: [
    ServerErrorWatch,
    { provide: TenantRunner, useValue: tenants },
    { provide: MetricsService, useValue: new MetricsService() },
  ],
  exports: [ServerErrorWatch, TenantRunner, MetricsService],
})
class FakeGlobals {}

describe('TelemetryModule wiring', () => {
  it('the API telemetry module raises errors.rate on a burst', async () => {
    tenants.forEachTenant.mockClear();
    alerts.raise.mockClear();
    const moduleRef = await Test.createTestingModule({
      imports: [FakeGlobals, TelemetryModule],
    })
      .overrideProvider(AlertsService)
      .useValue(alerts)
      .overrideProvider(AlertsStore)
      .useValue({})
      .overrideProvider(AlertsMetrics)
      .useValue({})
      .compile();

    try {
      await moduleRef.init();
      const watch = moduleRef.get(ServerErrorWatch);
      for (let i = 0; i < 6; i += 1) {
        watch.record('/v1/a', 'corr-w-0001', 10_000 + i);
      }
      await vi.waitFor(() => expect(alerts.raise).toHaveBeenCalledTimes(1));
      expect(alerts.raise).toHaveBeenCalledWith(
        scope,
        expect.objectContaining({ rule: 'errors.rate', correlationId: 'corr-w-0001' }),
      );
    } finally {
      await moduleRef.close();
    }
  });
});
