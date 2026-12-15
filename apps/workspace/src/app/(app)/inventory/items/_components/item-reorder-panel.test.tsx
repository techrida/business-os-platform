import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  listReorderRules: vi.fn(),
  requireStaffSession: vi.fn(),
  getGrants: vi.fn(),
}));
vi.mock('@/lib/api-reorder', () => ({ listReorderRules: mocks.listReorderRules }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (grants: Map<string, string>, permission: string) => grants.has(permission),
}));

import { ItemReorderPanel } from './item-reorder-panel';

const ID = '11111111-1111-4111-8111-111111111111';
const rule = {
  id: ID,
  itemId: ID,
  itemCode: 'CAB',
  itemName: 'Cable',
  unitCode: 'pcs',
  warehouseId: ID,
  warehouseCode: 'W1',
  minQuantity: '5.0000',
  reorderQuantity: '10.0000',
  preferredVendorId: null,
  preferredVendorName: null,
  active: true,
  available: '3.0000',
  onOrder: '2.0000',
  version: 1,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't' });
  mocks.getGrants.mockResolvedValue(new Map([['inventory.reorder.manage', 'all']]));
  mocks.listReorderRules.mockResolvedValue({ items: [rule], total: 1 });
});

describe('item reorder panel', () => {
  it("shows the item's rules and management link", async () => {
    const html = renderToStaticMarkup(await ItemReorderPanel({ itemId: ID, itemType: 'stock' }));
    expect(html).toContain('W1');
    expect(html).toContain('Manage reorder rules');
    expect(mocks.listReorderRules).toHaveBeenCalledWith(expect.anything(), {
      itemId: ID,
      limit: 100,
      offset: 0,
    });
  });

  it('shows the empty state and hides itself without the grant or on a service item', async () => {
    mocks.listReorderRules.mockResolvedValue({ items: [], total: 0 });
    const empty = renderToStaticMarkup(await ItemReorderPanel({ itemId: ID, itemType: 'stock' }));
    expect(empty).toContain('No reorder rule yet');

    mocks.getGrants.mockResolvedValue(new Map());
    expect(await ItemReorderPanel({ itemId: ID, itemType: 'stock' })).toBeNull();
    expect(await ItemReorderPanel({ itemId: ID, itemType: 'service' })).toBeNull();
    expect(mocks.listReorderRules).toHaveBeenCalledOnce();
  });
});
