// Unit tests for the integrations processor (unit X-S06; no database, no Valkey). Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/integrations.processor.test.ts
import type { Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import type { TenantRunner } from '../db/tenant-run';
import type { TxScope } from '../db/tx';
import { MetricsService } from '../obs/metrics.service';
import type { CallRunResult, IntegrationCallRunner } from './call-runner';
import { IntegrationsMetrics } from './integrations.metrics';
import { IntegrationsProcessor } from './integrations.processor';

const A = { tenantId: 'tenant-a', organizationId: 'org-a' };
const B = { tenantId: 'tenant-b', organizationId: 'org-b' };
const job = (name: string): Job => ({ name }) as Job;

const result = (counts: CallRunResult['counts']): CallRunResult => ({
  claimed: 0,
  succeeded: 0,
  retried: 0,
  dead: 0,
  counts,
});

/** A TenantRunner that calls back for A and B and reports failures the way forEachTenant does. */
const tenants = {
  async forEachTenant(job: string, fn: (scope: TxScope) => Promise<void>) {
    const failed: { tenantId: string; message: string }[] = [];
    for (const scope of [A, B]) {
      try {
        await fn(scope);
      } catch (error) {
        failed.push({ tenantId: scope.tenantId, message: (error as Error).message });
      }
    }
    expect(job).toBe('integrations.call');
    return { tenants: 2, failed, missing: [] };
  },
} as unknown as TenantRunner;

function build(runTenant: (scope: TxScope) => Promise<CallRunResult>) {
  const metricsService = new MetricsService();
  const runner = { runTenant: vi.fn(runTenant) };
  const processor = new IntegrationsProcessor(
    runner as unknown as IntegrationCallRunner,
    new IntegrationsMetrics(metricsService),
    tenants,
  );
  return { processor, runner, metricsService };
}

describe('IntegrationsProcessor', () => {
  it('W1 the processor runs every tenant and fills the gauge', async () => {
    const { processor, runner, metricsService } = build((scope) =>
      Promise.resolve(
        scope.tenantId === A.tenantId
          ? result({ queued: 2, running: 0, succeeded: 5, dead: 1 })
          : result({ queued: 3, running: 1, succeeded: 0, dead: 0 }),
      ),
    );
    await processor.process(job('integrations.call'));
    expect(runner.runTenant.mock.calls.map(([s]) => s)).toEqual([A, B]);
    const text = await metricsService.registry.metrics();
    expect(text).toContain('integration_calls_rows{status="queued"} 5');
    expect(text).toContain('integration_calls_rows{status="running"} 1');
    expect(text).toContain('integration_calls_rows{status="succeeded"} 5');
    expect(text).toContain('integration_calls_rows{status="dead"} 1');
    await expect(processor.process(job('x'))).rejects.toThrow('Unknown integrations job: x');
  });

  it('W2 a failed tenant fails the job after the others ran', async () => {
    const { processor, runner } = build((scope) =>
      scope.tenantId === A.tenantId
        ? Promise.reject(new Error('boom'))
        : Promise.resolve(result({ queued: 0, running: 0, succeeded: 0, dead: 0 })),
    );
    await expect(processor.process(job('integrations.call'))).rejects.toThrow(
      'integrations.call: 1 of 2 tenant(s) failed: tenant-a: boom',
    );
    expect(runner.runTenant).toHaveBeenCalledTimes(2);
  });
});
