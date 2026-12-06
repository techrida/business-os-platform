import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/settings/inventory/warehouses',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const session = { accessToken: 'tok', orgKind: 'staff', roles: ['founder'] };
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({ listWarehouses: vi.fn(), getWarehouse: vi.fn() }));
vi.mock('@/lib/api-warehouses', () => api);
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve(() => true),
}));
vi.mock('@/lib/registry/assemble', () => ({
  visibleTabs: () => [
    { id: 'supply.items', label: 'Items', href: '/inventory/items' },
    { id: 'supply.items.warehouses', label: 'Warehouses', href: '/settings/inventory/warehouses' },
  ],
}));
vi.mock('./actions', () => ({
  createWarehouseAction: vi.fn(),
  updateWarehouseAction: vi.fn(),
  retireWarehouseAction: vi.fn(),
  createLocationAction: vi.fn(),
  updateLocationAction: vi.fn(),
  changeLocationStatusAction: vi.fn(),
}));

const { default: WarehousesPage } = await import('./page');
const { default: WarehousePage } = await import('./[id]/page');

const ID = '11111111-1111-4111-8111-111111111111';
const MAIN = {
  id: ID,
  code: 'MAIN',
  name: 'Main',
  address: { line: 'Street 1', city: 'Kathmandu', country: 'NP' },
  status: 'active',
  isDefault: true,
  version: 1,
  locations: [
    {
      id: 'l1',
      warehouseId: ID,
      code: 'MAIN',
      name: 'Main',
      kind: 'storage',
      status: 'active',
      version: 1,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('warehouse settings pages', () => {
  it('lists warehouses with the default badge and the Items tabs, and shows the empty state', async () => {
    api.listWarehouses.mockResolvedValue([MAIN]);
    const html = renderToStaticMarkup(await WarehousesPage());
    expect(guard.requireSection).toHaveBeenCalledWith('inventory-warehouses');
    for (const text of ['Warehouses', 'Add warehouse', 'MAIN', 'Default', 'Street 1, Kathmandu']) {
      expect(html).toContain(text);
    }
    expect(html).toContain(`href="/settings/inventory/warehouses/${ID}"`);
    const nav = /<nav[^>]*aria-label="Items"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
    expect(nav?.[1]).toContain('Items');
    expect(nav?.[1]).toContain('Warehouses');

    api.listWarehouses.mockResolvedValue([]);
    expect(renderToStaticMarkup(await WarehousesPage())).toContain('No warehouses yet');

    api.getWarehouse.mockRejectedValue(new ApiError(404, 'GET failed'));
    await expect(WarehousePage({ params: Promise.resolve({ id: ID }) })).rejects.toThrow(
      'NOT_FOUND',
    );
  });
});
