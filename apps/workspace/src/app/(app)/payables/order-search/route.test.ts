import { beforeEach, expect, it, vi } from 'vitest';

import { PO_STATUS_LABEL } from '../../procurement/orders/_lib/model';

const api = vi.hoisted(() => ({ searchBillableOrders: vi.fn() }));
const bff = vi.hoisted(() => ({ routeSession: vi.fn() }));
const grants = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/lib/api-payables-orders', () => api);
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map()),
  hasGrant: () => grants.allowed,
}));
vi.mock('@/lib/bff', () => ({
  ...bff,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  errorResponse: () => Response.json({ error: { message: 'failed' } }, { status: 502 }),
}));

const { GET } = await import('./route');
const get = (query: string) =>
  GET(new Request(`https://workspace.test/payables/order-search?${query}`));

const VENDOR = '33333333-3333-4333-8333-333333333333';
const PO = '44444444-4444-4444-8444-444444444444';

beforeEach(() => {
  api.searchBillableOrders.mockReset();
  bff.routeSession.mockResolvedValue({ roles: ['accountant'] });
  grants.allowed = true;
});

it("answers the vendor's matching orders as picker options with number and status", async () => {
  api.searchBillableOrders.mockResolvedValue([
    { id: PO, number: 'PO-2083-0007', status: 'issued', vendorId: VENDOR },
  ]);
  const res = await get(`vendorId=${VENDOR}&q=0007`);
  expect(api.searchBillableOrders).toHaveBeenCalledWith(expect.anything(), {
    vendorId: VENDOR,
    q: '0007',
  });
  expect(await res.json()).toEqual({
    orders: [{ id: PO, label: `PO-2083-0007 · ${PO_STATUS_LABEL.issued.text}` }],
  });
});

it('asks nothing for a short search or a bad vendor and refuses a caller who cannot key in bills', async () => {
  expect(await (await get(`vendorId=${VENDOR}&q=7`)).json()).toEqual({ orders: [] });
  expect(await (await get('vendorId=nope&q=0007')).json()).toEqual({ orders: [] });
  expect(api.searchBillableOrders).not.toHaveBeenCalled();
  grants.allowed = false;
  expect((await get(`vendorId=${VENDOR}&q=0007`)).status).toBe(403);
});
