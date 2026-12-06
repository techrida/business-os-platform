import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ listCatalogItems: vi.fn() }));
const bff = vi.hoisted(() => ({ routeSession: vi.fn() }));
const grants = vi.hoisted(() => ({ allowed: true, asked: [] as string[] }));
vi.mock('@/lib/api-catalogue', () => api);
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map()),
  hasGrant: (_grants: unknown, permission: string) => {
    grants.asked.push(permission);
    return grants.allowed;
  },
}));
vi.mock('@/lib/bff', () => ({
  ...bff,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  errorResponse: () => Response.json({ error: { message: 'failed' } }, { status: 502 }),
}));

const { GET } = await import('./route');
const get = (query: string) =>
  GET(new Request(`https://workspace.test/inventory/item-search?${query}`));

const laptop = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'LAP-01',
  name: 'Laptop',
  itemType: 'stock',
  tracking: 'serial',
  unitId: '33333333-3333-4333-8333-333333333333',
  unitCode: 'pcs',
  categoryId: null,
  categoryName: null,
  status: 'active',
  salePrice: { currency: 'NPR', unitPrice: '1200.00' },
  availableQuantity: '4.0000',
};

beforeEach(() => {
  api.listCatalogItems.mockReset();
  bff.routeSession.mockResolvedValue({ roles: ['procurement'] });
  grants.allowed = true;
  grants.asked = [];
});

it('searches active items for the picker and refuses without catalogue.read', async () => {
  api.listCatalogItems.mockResolvedValue({ items: [laptop], total: 1 });
  const res = await get('q=lap&only=stock');
  expect(api.listCatalogItems).toHaveBeenCalledWith(expect.anything(), {
    q: 'lap',
    itemType: ['stock'],
    status: ['active'],
    limit: 20,
    offset: 0,
  });
  expect(await res.json()).toEqual({
    items: [
      {
        id: laptop.id,
        code: 'LAP-01',
        name: 'Laptop',
        itemType: 'stock',
        tracking: 'serial',
        unitCode: 'pcs',
      },
    ],
  });

  grants.allowed = false;
  const refused = await get('q=lap');
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({
    error: { message: 'Your roles do not include the item list.' },
  });
  expect(grants.asked).toContain('catalogue.read');
});

it('narrows to sold or purchased items and ignores an unknown only', async () => {
  api.listCatalogItems.mockResolvedValue({ items: [], total: 0 });
  await get('q=lap&only=sold');
  expect(api.listCatalogItems).toHaveBeenLastCalledWith(expect.anything(), {
    q: 'lap',
    isSold: true,
    status: ['active'],
    limit: 20,
    offset: 0,
  });
  await get('q=lap&only=purchased');
  expect(api.listCatalogItems).toHaveBeenLastCalledWith(expect.anything(), {
    q: 'lap',
    isPurchased: true,
    status: ['active'],
    limit: 20,
    offset: 0,
  });
  await get('q=lap&only=everything');
  expect(api.listCatalogItems).toHaveBeenLastCalledWith(expect.anything(), {
    q: 'lap',
    status: ['active'],
    limit: 20,
    offset: 0,
  });
});
