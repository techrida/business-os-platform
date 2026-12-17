import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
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
  getPermissionCheck: () => Promise.resolve((permission: string) => held.grants.has(permission)),
}));
vi.mock('@/lib/registry/assemble', async (original) => ({
  ...(await original<typeof import('@/lib/registry/assemble')>()),
  visibleTabs: () => [],
}));
const api = vi.hoisted(() => ({ listStockMovements: vi.fn(), listWarehouses: vi.fn() }));
vi.mock('@/lib/api-stock', () => ({ listStockMovements: api.listStockMovements }));
vi.mock('@/lib/api-warehouses', () => ({ listWarehouses: api.listWarehouses }));
vi.mock('@/lib/api-catalogue', () => ({ getCatalogItem: vi.fn(), listCatalogCategories: vi.fn() }));

const { default: MovementsPage } = await import('./page');
const ITEM = '11111111-1111-4111-8111-111111111111';

const render = async (grants: string[]) => {
  held.grants = new Set(grants);
  const page = await MovementsPage({
    searchParams: Promise.resolve({ itemId: ITEM, from: '2026-11-01', movementType: 'delivery' }),
  });
  return renderToStaticMarkup(page as ReactElement);
};

beforeEach(() => {
  vi.clearAllMocks();
  held.grants = new Set(['inventory.stock.read', 'inventory.report.read']);
  api.listWarehouses.mockResolvedValue([]);
  api.listStockMovements.mockResolvedValue({ items: [], total: 0 });
});

describe('the movements export link', () => {
  it('keeps item and date filters and drops movement type', async () => {
    const html = await render(['inventory.stock.read', 'inventory.report.read']);
    expect(html).toContain(
      `href="/inventory/reports/movements/export?itemId=${ITEM}&amp;from=2026-11-01"`,
    );
    expect(html).toContain('>Export CSV</a>');
    expect(html).not.toContain(
      `href="/inventory/reports/movements/export?itemId=${ITEM}&amp;from=2026-11-01&amp;movementType`,
    );
  });

  it('hides the link without inventory report permission', async () => {
    const html = await render(['inventory.stock.read']);
    expect(html).not.toContain('Export CSV');
  });
});
