import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  usePathname: () => '/inventory/movements',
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
  listStockMovements: vi.fn(),
  listWarehouses: vi.fn(),
  getCatalogItem: vi.fn(),
}));
vi.mock('@/lib/api-stock', () => ({
  listStock: vi.fn(),
  listStockMovements: api.listStockMovements,
  getItemAvailability: vi.fn(),
}));
vi.mock('@/lib/api-warehouses', () => ({ listWarehouses: api.listWarehouses }));
vi.mock('@/lib/api-catalogue', () => ({
  listCatalogCategories: vi.fn(),
  getCatalogItem: api.getCatalogItem,
}));

const { default: MovementsPage } = await import('./page');

const ITEM = '11111111-1111-4111-8111-111111111111';
const W1 = '22222222-2222-4222-8222-222222222222';
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[\s\u00a0\u202f]+/g, ' ');
const render = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await MovementsPage({ searchParams: Promise.resolve(params) })) as ReactElement,
  );
/** The text of each body cell, row by row. */
const cells = (html: string) =>
  [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) =>
    [...(m[1] ?? '').matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)].map((c) =>
      visible(c[1] ?? '').trim(),
    ),
  );

const movement = {
  id: '44444444-4444-4444-8444-444444444444',
  movementSeq: 2,
  occurredOn: '2026-12-06',
  createdAt: '2026-12-06T10:00:00.000Z',
  movementType: 'delivery',
  sourceType: 'delivery_order',
  sourceId: '55555555-5555-4555-8555-555555555555',
  sourceNumber: null,
  itemId: ITEM,
  itemCode: 'CAB',
  itemName: 'Cable',
  warehouseCode: 'W1',
  locationCode: 'MAIN',
  batchNo: null,
  quantity: '-2.0000',
  runningQuantity: '8.0000',
  valueNpr: '-200.00',
  createdByName: 'Staff One',
};
const receipt = {
  ...movement,
  id: '66666666-6666-4666-8666-666666666666',
  movementSeq: 1,
  movementType: 'receipt',
  sourceType: 'receipt',
  sourceId: '77777777-7777-4777-8777-777777777777',
  sourceNumber: 'RCV-001',
  quantity: '10.0000',
  runningQuantity: '10.0000',
  valueNpr: '1000.00',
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
      locations: [],
    },
  ]);
  api.listStockMovements.mockResolvedValue({ items: [movement, receipt], total: 2 });
});

describe('the movements page', () => {
  it('lists movements, adds Balance for one item and Value for cost readers', async () => {
    const html = await render();
    const text = visible(html);
    expect(html).toMatch(/<h1[^>]*>Movements<\/h1>/);
    const [header, delivery, received] = cells(html);
    expect(header).toEqual([
      'Date',
      'Type',
      'Document',
      'Item',
      'In',
      'Out',
      'Location',
      'By',
      'Value',
    ]);
    expect(text).not.toContain('Balance');
    expect(received?.slice(1, 6)).toEqual(['Receipt', 'RCV-001', 'CAB Cable', '10', '']);
    expect(delivery?.slice(4, 6)).toEqual(['', '2']);
    expect(html).toContain('href="/procurement/receipts/77777777-7777-4777-8777-777777777777"');

    const one = await render({ itemId: ITEM });
    expect(cells(one)[0]).toContain('Balance');
    expect(visible(one)).toContain('Item: CAB Cable');
    expect(visible(one)).toContain('Clear item');
    expect(api.listStockMovements).toHaveBeenLastCalledWith(
      session,
      expect.objectContaining({ itemId: ITEM, limit: 25, offset: 0 }),
    );

    api.listStockMovements.mockResolvedValue({ items: [], total: 0 });
    expect(visible(await render())).toContain('No movements in this period');
  });

  it('keeps item and date filters and drops movement type on the export link', async () => {
    held.grants = new Set(['inventory.stock.read', 'inventory.report.read']);
    api.listStockMovements.mockResolvedValue({ items: [], total: 0 });
    const html = await render({ itemId: ITEM, from: '2026-11-01', movementType: 'delivery' });
    expect(html).toContain(
      `href="/inventory/reports/movements/export?itemId=${ITEM}&amp;from=2026-11-01"`,
    );
    expect(html).toContain('>Export CSV</a>');
    expect(html).not.toContain(
      `href="/inventory/reports/movements/export?itemId=${ITEM}&amp;from=2026-11-01&amp;movementType`,
    );
  });

  it('hides the export link without inventory report permission', async () => {
    held.grants = new Set(['inventory.stock.read']);
    api.listStockMovements.mockResolvedValue({ items: [], total: 0 });
    const html = await render({ itemId: ITEM, from: '2026-11-01', movementType: 'delivery' });
    expect(html).not.toContain('Export CSV');
  });
});
