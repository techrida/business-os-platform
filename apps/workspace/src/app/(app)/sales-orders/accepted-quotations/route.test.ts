import { beforeEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn<() => Promise<unknown>>(),
  can: vi.fn<(permission: string) => boolean>(),
  listQuotations: vi.fn(),
}));
vi.mock('@/lib/bff', async (original) => ({
  ...(await original<typeof import('@/lib/bff')>()),
  routeSession: mocks.routeSession,
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: () => Promise.resolve({}) }));
vi.mock('@/components/p2/quotations/api', () => ({ listQuotations: mocks.listQuotations }));

const { GET } = await import('./route');

const VERSION = '22222222-2222-4222-8222-222222222222';
const ask = (q: string) =>
  GET(new Request(`https://app.test/sales-orders/accepted-quotations?q=${q}`));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue({ accessToken: 't', orgKind: 'staff' });
  mocks.can.mockReturnValue(true);
});

describe('GET /sales-orders/accepted-quotations', () => {
  it('answers the accepted quotations with no confirmed order that match, as the signed-in user', async () => {
    mocks.listQuotations.mockResolvedValue([
      {
        currentVersionId: VERSION,
        number: 'QT-201',
        customerName: 'Far customer',
        total: '1000.00',
        currency: 'NPR',
      },
    ]);
    const res = await ask('QT-201');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { options: { versionId: string; number: string }[] };
    expect(body.options).toMatchObject([{ versionId: VERSION, number: 'QT-201' }]);
    expect(mocks.listQuotations).toHaveBeenCalledWith(expect.anything(), {
      status: 'accepted',
      withoutConfirmedOrder: true,
      q: 'QT-201',
      limit: 20,
    });
  });

  it('asks nothing for an empty search', async () => {
    expect(await (await ask('%20')).json()).toEqual({ options: [] });
    expect(mocks.listQuotations).not.toHaveBeenCalled();
  });

  it('refuses someone who may not confirm orders', async () => {
    mocks.can.mockReturnValue(false);
    expect((await ask('QT')).status).toBe(403);
    expect(mocks.can).toHaveBeenCalledWith('sales_order.confirm');
    expect(mocks.listQuotations).not.toHaveBeenCalled();
  });
});
