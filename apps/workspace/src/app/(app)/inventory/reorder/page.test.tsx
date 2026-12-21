import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getGrants: vi.fn(),
  getPermissionCheck: vi.fn(),
  listVendors: vi.fn(),
  listDepartments: vi.fn(),
  listCostCenters: vi.fn(),
  loadEnabledCurrencies: vi.fn(),
  listReorderAlerts: vi.fn(),
  listReorderRules: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (grants: Map<string, string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-vendors', () => ({ listVendors: mocks.listVendors }));
vi.mock('@/lib/api-procurement', () => ({
  listDepartments: mocks.listDepartments,
  listCostCenters: mocks.listCostCenters,
}));
vi.mock('@/lib/enabled-currencies.server', () => ({
  loadEnabledCurrencies: mocks.loadEnabledCurrencies,
}));
vi.mock('@/lib/api-reorder', () => ({
  listReorderAlerts: mocks.listReorderAlerts,
  listReorderRules: mocks.listReorderRules,
}));
vi.mock('@/components/ui/hub-layout', () => ({
  HubLayout: ({ children }: { children: React.ReactNode }) => createElement('main', null, children),
}));
vi.mock('./_components/reorder-rule-dialog', () => ({ ReorderRuleDialog: () => null }));
vi.mock('./_components/raise-request-dialog', () => ({
  RaiseRequestDialog: () => createElement('button', null, 'Raise purchase request'),
}));

import ReorderPage from './page';

const ID = '11111111-1111-4111-8111-111111111111';
const alert = {
  id: ID,
  ruleId: ID,
  itemId: ID,
  itemCode: 'CAB',
  itemName: 'Cable',
  unitCode: 'pcs',
  warehouseId: ID,
  warehouseCode: 'W1',
  openedAt: '2026-12-01T00:00:00.000Z',
  availableAtOpen: '3.0000',
  available: '3.0000',
  minQuantity: '5.0000',
  reorderQuantity: '10.0000',
  onOrder: '2.0000',
  preferredVendorId: null,
  preferredVendorName: null,
  purchaseRequestId: null,
  purchaseRequestNumber: null,
  resolvedAt: null,
  resolvedReason: null,
};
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

async function html() {
  return renderToStaticMarkup(await ReorderPage());
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't' });
  mocks.getGrants.mockResolvedValue(
    new Map([
      ['inventory.reorder.manage', 'all'],
      ['procurement.pr.create', 'all'],
    ]),
  );
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.listVendors.mockResolvedValue({ items: [], total: 0 });
  mocks.listDepartments.mockResolvedValue([]);
  mocks.listCostCenters.mockResolvedValue([]);
  mocks.loadEnabledCurrencies.mockResolvedValue(['NPR']);
  mocks.listReorderAlerts.mockResolvedValue({ items: [alert], total: 1 });
  mocks.listReorderRules.mockResolvedValue({ items: [rule], total: 1 });
});

describe('reorder page', () => {
  it('lists alerts and rules and hides raising without the create grant', async () => {
    expect(await html()).toContain('Raise purchase request');
    mocks.getGrants.mockResolvedValue(new Map([['inventory.reorder.manage', 'all']]));
    const rendered = await html();
    expect(rendered).toContain('Reorder');
    expect(rendered).toContain('Alerts');
    expect(rendered).toContain('Rules');
    expect(rendered).not.toContain('Raise purchase request');
    expect(rendered).toContain('Cable');
  });

  it('shows both empty states and gives a status message without the manage grant', async () => {
    mocks.listReorderAlerts.mockResolvedValue({ items: [], total: 0 });
    mocks.listReorderRules.mockResolvedValue({ items: [], total: 0 });
    const empty = await html();
    expect(empty).toContain('Nothing is below its minimum');
    expect(empty).toContain('No reorder rules yet');

    mocks.listReorderAlerts.mockClear();
    mocks.getGrants.mockResolvedValue(new Map());
    const denied = await html();
    expect(denied).toContain('Your roles do not include reorder rules.');
    expect(mocks.listReorderAlerts).not.toHaveBeenCalled();
  });
});
