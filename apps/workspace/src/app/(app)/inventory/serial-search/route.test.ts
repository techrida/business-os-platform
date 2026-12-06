import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ listStockSerials: vi.fn() }));
const bff = vi.hoisted(() => ({ routeSession: vi.fn() }));
const grants = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/lib/api-serials', () => api);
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
const ITEM = '11111111-1111-4111-8111-111111111111';
const LOCATION = '22222222-2222-4222-8222-222222222222';
const get = (query: string) =>
  GET(new Request(`https://workspace.test/inventory/serial-search${query}`));

beforeEach(() => {
  api.listStockSerials.mockReset();
  bff.routeSession.mockResolvedValue({ roles: ['warehouse'] });
  grants.allowed = true;
});

it('lists in-stock units of an item and refuses without the grant', async () => {
  api.listStockSerials.mockResolvedValue({
    items: [{ id: 's1', serialNo: 'SN-1', itemCode: 'LAP', status: 'in_stock' }],
    total: 1,
  });
  const res = await get(`?itemId=${ITEM}&locationId=${LOCATION}`);
  expect(api.listStockSerials).toHaveBeenCalledWith(expect.anything(), {
    itemId: ITEM,
    locationId: LOCATION,
    status: ['in_stock'],
    q: undefined,
    limit: 100,
    offset: 0,
  });
  expect(await res.json()).toEqual({ serials: [{ id: 's1', serialNo: 'SN-1' }] });

  api.listStockSerials.mockClear();
  expect(await (await get('')).json()).toEqual({ serials: [] });
  expect(await (await get('?itemId=not-a-uuid')).json()).toEqual({ serials: [] });
  expect(api.listStockSerials).not.toHaveBeenCalled();

  grants.allowed = false;
  const refused = await get(`?itemId=${ITEM}`);
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ error: { message: 'Your roles do not include stock.' } });
});
