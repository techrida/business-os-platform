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
  usePathname: () => '/inventory/items',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['finance'] } as Session;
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
    { id: 'supply.items.items', label: 'Items', href: '/inventory/items' },
    { id: 'supply.items.warehouses', label: 'Warehouses', href: '/inventory/warehouses' },
  ],
}));
const api = vi.hoisted(() => ({
  listCatalogItems: vi.fn(),
  listCatalogCategories: vi.fn(),
  getCatalogItem: vi.fn(),
}));
vi.mock('@/lib/api-catalogue', () => ({
  ...api,
  createCatalogItem: vi.fn(),
  updateCatalogItem: vi.fn(),
  setCatalogItemStatus: vi.fn(),
  addCatalogItemPrice: vi.fn(),
  getCatalogItemOptions: vi.fn(),
}));

// The stock/reorder sections are async server components, which renderToStaticMarkup cannot render; their own tests
// cover them. Here the stock section stands in with the empty state of a stock item.
vi.mock('./_components/item-stock-panel', () => ({
  ItemStockPanel: ({ itemType }: { itemType: string }) =>
    itemType === 'stock' ? <p>No stock yet</p> : null,
}));
vi.mock('./_components/item-reorder-panel', () => ({ ItemReorderPanel: () => null }));
vi.mock('./_components/item-recent-movements', () => ({ ItemRecentMovements: () => null }));

const { default: ItemsPage } = await import('./page');
const { default: ItemPage } = await import('./[id]/page');

const ID = '11111111-1111-4111-8111-111111111111';
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[\s\u00a0\u202f]+/g, ' ');
const renderList = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await ItemsPage({ searchParams: Promise.resolve(params) })) as ReactElement,
  );
const renderItem = async () =>
  renderToStaticMarkup((await ItemPage({ params: Promise.resolve({ id: ID }) })) as ReactElement);

const laptop = {
  id: ID,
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
  availableQuantity: null,
};
const laptopView = {
  ...laptop,
  description: null,
  hsCode: null,
  defaultTaxCodeId: null,
  brand: null,
  model: null,
  warrantyMonths: null,
  isSold: true,
  isPurchased: true,
  version: 1,
  retiredAt: null,
  prices: [],
  can: { edit: true, price: false, retire: true, restore: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  held.grants = new Set(['catalogue.read', 'catalogue.write']);
  api.listCatalogItems.mockResolvedValue({ items: [laptop], total: 1 });
  api.listCatalogCategories.mockResolvedValue([]);
  api.getCatalogItem.mockResolvedValue(laptopView);
});

describe('the item pages', () => {
  it('lists items with tabs and New item, shows the empty state, and the item page shows prices', async () => {
    const html = await renderList();
    const text = visible(html);
    expect(text).toContain('Items');
    expect(text).toContain('New item');
    expect(html).toContain('aria-label="Items"');
    expect(html).toContain('href="/inventory/warehouses"');
    expect(text).toContain('LAP-01');
    expect(text).toContain('Stock item');
    expect(text).toContain(visible(money('1200.00', 'NPR')));
    expect(api.listCatalogItems).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ status: ['active'], limit: 25, offset: 0 }),
    );

    api.listCatalogItems.mockResolvedValue({ items: [], total: 0 });
    expect(visible(await renderList())).toContain('No items yet');

    held.grants = new Set();
    const refused = visible(await renderList());
    expect(refused).toContain('Your roles do not include the item list.');
    expect(refused).not.toContain('New item');

    held.grants = new Set(['catalogue.read']);
    const item = visible(await renderItem());
    expect(item).toContain('LAP-01 Laptop');
    expect(item).toContain('No prices yet');
    expect(item).toContain('No stock yet');
    expect(item).toContain('Edit');
    expect(item).not.toContain('Add price');
  });

  it('marks the price in force and offers Add price and Restore on a retired item', async () => {
    api.getCatalogItem.mockResolvedValue({
      ...laptopView,
      status: 'retired',
      itemType: 'service',
      tracking: 'none',
      prices: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          currency: 'NPR',
          unitPrice: '1200.00',
          effectiveFrom: '2026-01-01',
          createdAt: '2026-01-01T03:00:00.000Z',
        },
      ],
      can: { edit: false, price: true, retire: false, restore: true },
    });
    const text = visible(await renderItem());
    expect(text).toContain('In force');
    expect(text).toContain('Retired');
    expect(text).toContain('Add price');
    expect(text).toContain('Restore');
    expect(text).not.toContain('No stock yet');
  });
});
