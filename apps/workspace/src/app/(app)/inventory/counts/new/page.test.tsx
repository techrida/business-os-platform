import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  listCatalogCategories: vi.fn(),
  getInventoryCountBlindDefault: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-catalogue', () => ({ listCatalogCategories: mocks.listCatalogCategories }));
vi.mock('@/lib/api-admin', () => ({
  getInventoryCountBlindDefault: mocks.getInventoryCountBlindDefault,
}));
vi.mock('../_components/count-form', () => ({
  CountForm: ({ blindDefault }: { blindDefault: boolean }) => (
    <div data-testid="count-form" data-blind-default={String(blindDefault)} />
  ),
}));

import NewCountPage from './page';

const SESSION = { sub: 'u-1', roles: ['accountant'] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(SESSION);
  mocks.getPermissionCheck.mockResolvedValue(
    (permission: string) => permission === 'inventory.count.manage',
  );
  mocks.listCatalogCategories.mockResolvedValue([{ id: 'cat-1', code: 'CAB', name: 'Cables' }]);
  mocks.getInventoryCountBlindDefault.mockResolvedValue({
    key: 'inventory.count.blind_default',
    value: true,
    version: null,
  });
});

describe('NewCountPage', () => {
  it('loads the blind default through the count-manager route and renders the form', async () => {
    mocks.getInventoryCountBlindDefault.mockResolvedValue({
      key: 'inventory.count.blind_default',
      value: false,
      version: 2,
    });
    const html = renderToStaticMarkup(await NewCountPage());
    expect(mocks.getInventoryCountBlindDefault).toHaveBeenCalledWith(SESSION);
    expect(html).toContain('data-testid="count-form"');
    expect(html).toContain('data-blind-default="false"');
  });

  it('refuses a caller without inventory.count.manage before calling the API', async () => {
    mocks.getPermissionCheck.mockResolvedValue(() => false);
    const html = renderToStaticMarkup(await NewCountPage());
    expect(mocks.getInventoryCountBlindDefault).not.toHaveBeenCalled();
    expect(html).not.toContain('data-testid="count-form"');
  });
});
