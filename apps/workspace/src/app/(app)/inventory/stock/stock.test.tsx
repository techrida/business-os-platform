import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { money } from '@/lib/kernel-format';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  usePathname: () => '/inventory/stock',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['warehouse'] } as Session;
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn(() => Promise.resolve(session)) }));
const held = vi.hoisted(() => ({ grants: new Set<string>() }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(held.grants),
  hasGrant: (grants: Set<string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve((p: string) => held.grants.has(p)),
}));
vi.mock('@/lib/registry/assemble', async (original) => ({
  ...(await original<typeof import('@/lib/registry/assemble')>()),
  visibleTabs: () => [
    { id: 'supply.stock.on-hand', label: 'On hand', href: '/inventory/stock' },
    { id: 'supply.stock.movements', label: 'Movements', href: '/inventory/movements' },
  ],
}));
const api = vi.hoisted(() => ({
  listStock: vi.fn(),
  listWarehouses: vi.fn(),
  listCatalogCategories: vi.fn(),
}));
vi.mock('@/lib/api-stock', () => ({
  listStock: api.listStock,
  listStockMovements: vi.fn(),
  getItemAvailability: vi.fn(),
}));
vi.mock('@/lib/api-warehouses', () => ({ listWarehouses: api.listWarehouses }));
vi.mock('@/lib/api-catalogue', () => ({
  listCatalogCategories: api.listCatalogCategories,
  getCatalogItem: vi.fn(),
}));

const { default: StockPage } = await import('./page');

const ITEM = '11111111-1111-4111-8111-111111111111';
const W1 = '22222222-2222-4222-8222-222222222222';
const MAIN = '33333333-3333-4333-8333-333333333333';
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[\s\u00a0\u202f]+/g, ' ');
const render = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await StockPage({ searchParams: Promise.resolve(params) })) as ReactElement,
  );

const row = {
  itemId: ITEM,
  itemCode: 'CAB',
  itemName: 'Cable',
  unitCode: 'pcs',
  tracking: 'none',
  warehouseId: W1,
  warehouseCode: 'W1',
  locationId: MAIN,
  locationCode: 'MAIN',
  locationKind: 'storage',
  batchId: null,
  batchNo: null,
  expiryOn: null,
  quantity: '8.0000',
  reserved: '3.0000',
  available: '5.0000',
  valueNpr: '800.00',
};

beforeEach(() => {
  vi.clearAllMocks();
  held.grants = new Set(['inventory.stock.read', 'inventory.cost.read', 'catalogue.read']);
  api.listWarehouses.mockResolvedValue([
    {
      id: W1,
      code: 'W1',
      name: 'Main store',
      address: null,
      status: 'active',
      isDefault: true,
      version: 1,
      locations: [
        {
          id: MAIN,
          warehouseId: W1,
          code: 'MAIN',
          name: 'Main',
          kind: 'storage',
          status: 'active',
          version: 1,
        },
      ],
    },
  ]);
  api.listCatalogCategories.mockResolvedValue([]);
  api.listStock.mockResolvedValue({ items: [row], total: 1 });
});

describe('the stock page', () => {
  it('lists stock with value for cost readers, shows the empty states and the no-access alert', async () => {
    const html = await render();
    const text = visible(html);
    expect(html).toMatch(/<h1[^>]*>Stock<\/h1>/);
    expect(text).toContain('On hand');
    expect(text).toContain('Movements');
    for (const header of ['Item', 'Warehouse', 'Location', 'On hand', 'Reserved', 'Available']) {
      expect(text).toContain(header);
    }
    expect(html).toMatch(/<th[^>]*>Value<\/th>/);
    expect(text).toContain('CAB');
    expect(text).toContain('8 pcs');
    expect(html).toContain(`href="/inventory/movements?itemId=${ITEM}"`);
    expect(text).toContain(visible(money('800.00')));
    expect(api.listStock).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ onlyAvailable: true, limit: 25, offset: 0 }),
    );

    held.grants = new Set(['inventory.stock.read']);
    expect(await render()).not.toMatch(/<th[^>]*>Value<\/th>/);

    api.listStock.mockResolvedValue({ items: [], total: 0 });
    expect(visible(await render())).toContain('No stock yet');
    const filtered = visible(await render({ q: 'zz' }));
    expect(filtered).toContain('No stock matches');
    expect(filtered).toContain('Clear filters');

    api.listStock.mockClear();
    held.grants = new Set();
    expect(visible(await render())).toContain('Your roles do not include stock.');
    expect(api.listStock).not.toHaveBeenCalled();
  });
});
