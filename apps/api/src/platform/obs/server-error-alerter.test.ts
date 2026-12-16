import { describe, expect, it, vi } from 'vitest';

import { ServerErrorAlerter } from './server-error-alerter';
import { ServerErrorWatch } from './server-errors';

const scopeA = { tenantId: 'tenant-a', organizationId: 'org-a' };
const scopeB = { tenantId: 'tenant-b', organizationId: 'org-b' };
const actor = { kind: 'system' as const, id: 'system:errors', correlationId: 'corr-test' };

function tenantRunner() {
  return {
    forEachTenant: vi.fn(
      async (
        _job: string,
        fn: (tenantScope: typeof scopeA, jobActor: typeof actor) => Promise<void>,
      ): Promise<{
        tenants: number;
        failed: readonly { tenantId: string; message: string }[];
      }> => {
        await fn(scopeA, actor);
        await fn(scopeB, actor);
        return { tenants: 2, failed: [] };
      },
    ),
  };
}

describe('ServerErrorAlerter', () => {
  it('sends one errors.rate alert to each tenant with the id of the last error', async () => {
    const watch = new ServerErrorWatch();
    const tenants = tenantRunner();
    const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };
    const alerter = new ServerErrorAlerter(watch, tenants as never, alerts as never);
    alerter.onModuleInit();

    for (let i = 0; i < 6; i += 1) {
      watch.record('/v1/invoices/:id', `corr-x-000${i + 1}`, 3_600_000 + i);
    }
    await vi.waitFor(() => expect(alerts.raise).toHaveBeenCalledTimes(2));

    expect(tenants.forEachTenant).toHaveBeenCalledWith('errors', expect.any(Function));
    expect(alerts.raise).toHaveBeenNthCalledWith(1, scopeA, {
      rule: 'errors.rate',
      message:
        '6 server errors (HTTP 500 and above) in the last 5 minutes. Last route: /v1/invoices/:id.',
      dedupeKey: 'errors.rate:1',
      correlationId: 'corr-x-0006',
    });
    expect(alerts.raise).toHaveBeenNthCalledWith(2, scopeB, {
      rule: 'errors.rate',
      message:
        '6 server errors (HTTP 500 and above) in the last 5 minutes. Last route: /v1/invoices/:id.',
      dedupeKey: 'errors.rate:1',
      correlationId: 'corr-x-0006',
    });
  });

  it('a burst without a correlation id sends no correlationId field', async () => {
    const tenants = {
      forEachTenant: vi.fn(async (_job: string, fn: (scope: typeof scopeA) => Promise<void>) => {
        await fn(scopeA);
        return { tenants: 1, failed: [] };
      }),
    };
    const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };
    const alerter = new ServerErrorAlerter(
      new ServerErrorWatch(),
      tenants as never,
      alerts as never,
    );

    await alerter.send({ count: 6, route: '/v1/a', correlationId: null, atMs: 0 });

    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(alerts.raise.mock.calls[0]?.[1]).not.toHaveProperty('correlationId');
  });

  it('a failed tenant list is retried a minute later and never throws', async () => {
    const watch = new ServerErrorWatch();
    const retryAfter = vi.spyOn(watch, 'retryAfter');
    const tenants = { forEachTenant: vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')) };
    const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };
    const alerter = new ServerErrorAlerter(watch, tenants as never, alerts as never);

    await expect(
      alerter.send({ count: 6, route: '/v1/a', correlationId: 'corr-0001', atMs: 0 }),
    ).resolves.toBeUndefined();

    expect(retryAfter).toHaveBeenCalledWith(60_000);
  });

  it('a tenant that failed is retried too', async () => {
    const watch = new ServerErrorWatch();
    const retryAfter = vi.spyOn(watch, 'retryAfter');
    const tenants = {
      forEachTenant: vi.fn().mockResolvedValue({
        tenants: 1,
        failed: [{ tenantId: 'tenant-a', message: 'private failure detail' }],
      }),
    };
    const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };
    const alerter = new ServerErrorAlerter(watch, tenants as never, alerts as never);

    await alerter.send({ count: 6, route: '/v1/a', correlationId: 'corr-0001', atMs: 0 });

    expect(retryAfter).toHaveBeenCalledWith(60_000);
  });

  it('a second burst in the same hour sweeps no tenants again', async () => {
    const watch = new ServerErrorWatch();
    const tenants = tenantRunner();
    const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };
    const alerter = new ServerErrorAlerter(watch, tenants as never, alerts as never);

    await alerter.send({ count: 6, route: '/v1/a', correlationId: 'corr-0001', atMs: 3_600_000 });
    await alerter.send({ count: 7, route: '/v1/a', correlationId: 'corr-0002', atMs: 3_600_200 });
    await alerter.send({ count: 6, route: '/v1/a', correlationId: 'corr-0003', atMs: 7_200_000 });

    expect(tenants.forEachTenant).toHaveBeenCalledTimes(2);
  });

  it('a sweep with a failed tenant does not mark the hour as sent', async () => {
    const watch = new ServerErrorWatch();
    const tenants = tenantRunner();
    tenants.forEachTenant.mockResolvedValueOnce({
      tenants: 2,
      failed: [{ tenantId: 'tenant-b', message: 'private failure detail' }],
    });
    const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };
    const alerter = new ServerErrorAlerter(watch, tenants as never, alerts as never);

    await alerter.send({ count: 6, route: '/v1/a', correlationId: 'corr-0001', atMs: 3_600_000 });
    await alerter.send({ count: 6, route: '/v1/a', correlationId: 'corr-0002', atMs: 3_600_200 });

    expect(tenants.forEachTenant).toHaveBeenCalledTimes(2);
  });
});
