import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ listWarehouses: vi.fn() }));
const bff = vi.hoisted(() => ({ routeSession: vi.fn() }));
const grants = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/lib/api-warehouses', () => api);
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

beforeEach(() => {
  api.listWarehouses.mockReset();
  bff.routeSession.mockResolvedValue({ roles: ['operations_head'] });
  grants.allowed = true;
});

it('answers active warehouses with their active locations and refuses a caller without stock read', async () => {
  api.listWarehouses.mockResolvedValue([
    {
      id: 'w1',
      code: 'MAIN',
      name: 'Main',
      address: null,
      status: 'active',
      isDefault: true,
      version: 1,
      locations: [
        {
          id: 'l1',
          warehouseId: 'w1',
          code: 'MAIN',
          name: 'Main',
          kind: 'storage',
          status: 'active',
          version: 1,
        },
        {
          id: 'l2',
          warehouseId: 'w1',
          code: 'OLD',
          name: 'Old',
          kind: 'storage',
          status: 'retired',
          version: 2,
        },
      ],
    },
  ]);
  const res = await GET();
  expect(api.listWarehouses).toHaveBeenCalledWith(expect.anything(), { status: ['active'] });
  expect(await res.json()).toEqual({
    warehouses: [
      {
        id: 'w1',
        code: 'MAIN',
        name: 'Main',
        isDefault: true,
        locations: [{ id: 'l1', code: 'MAIN', name: 'Main', kind: 'storage' }],
      },
    ],
  });

  grants.allowed = false;
  const refused = await GET();
  expect(refused.status).toBe(403);
});
