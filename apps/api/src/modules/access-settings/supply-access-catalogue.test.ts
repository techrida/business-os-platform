import { describe, expect, it } from 'vitest';

import {
  ACCESS_PERMISSION_CATALOGUE,
  ACCESS_PERMISSION_GROUPS,
  MAKER_CHECKER_CONFLICTS,
} from './access-catalogue';

const SUPPLY_KEYS = [
  'catalogue.read',
  'catalogue.write',
  'catalogue.price.write',
  'inventory.stock.read',
  'inventory.cost.read',
  'inventory.warehouse.manage',
  'inventory.stock.move',
  'inventory.delivery.prepare',
  'inventory.delivery.dispatch',
  'inventory.delivery.acknowledge',
  'inventory.return.manage',
  'inventory.adjustment.request',
  'inventory.count.manage',
  'inventory.count.enter',
  'inventory.reorder.manage',
  'inventory.report.read',
  'procurement.report.read',
] as const;

const SUPPLY_LABELS: readonly (readonly [string, string])[] = [
  ['procurement.report.read', 'See procurement reports'],
  ['catalogue.read', 'See items and categories'],
  ['catalogue.write', 'Create and edit items and categories'],
  ['catalogue.price.write', 'Set item prices'],
  ['inventory.stock.read', 'See stock, movements, serials and batches'],
  ['inventory.cost.read', 'See stock cost and value'],
  ['inventory.warehouse.manage', 'Manage warehouses and locations'],
  ['inventory.stock.move', 'Issue, transfer and receive returned stock'],
  ['inventory.delivery.prepare', 'Prepare delivery orders'],
  ['inventory.delivery.dispatch', 'Dispatch delivery orders'],
  ['inventory.delivery.acknowledge', 'Record that the customer received a delivery'],
  ['inventory.return.manage', 'Authorise and settle returns'],
  ['inventory.adjustment.request', 'Request stock adjustments'],
  ['inventory.count.manage', 'Start and review stock counts'],
  ['inventory.count.enter', 'Enter stock counts'],
  ['inventory.reorder.manage', 'Manage reorder rules'],
  ['inventory.report.read', 'See inventory reports'],
];

describe('Supply entries of the access catalogue (P7)', () => {
  it('shows Items and Inventory right after Procurement', () => {
    const keys = ACCESS_PERMISSION_GROUPS.map((g) => g.key);
    const procurement = keys.indexOf('procurement');
    expect(procurement).toBeGreaterThanOrEqual(0);
    const catalogue = ACCESS_PERMISSION_GROUPS[procurement + 1];
    const inventory = ACCESS_PERMISSION_GROUPS[procurement + 2];
    expect(catalogue?.key).toBe('catalogue');
    expect(catalogue?.label).toBe('Items');
    expect(catalogue?.permissions.map(String)).toEqual(SUPPLY_KEYS.slice(0, 3));
    expect(inventory?.key).toBe('inventory');
    expect(inventory?.label).toBe('Inventory');
    expect(inventory?.permissions.map(String)).toEqual(SUPPLY_KEYS.slice(3, 16));
    expect(String(ACCESS_PERMISSION_GROUPS[procurement]?.permissions.at(-1))).toBe(
      'procurement.report.read',
    );
  });

  it.each(SUPPLY_LABELS)('labels %s as an on/off staff key', (key, label) => {
    const entry = ACCESS_PERMISSION_CATALOGUE.find((p) => String(p.key) === key);
    expect(entry?.label).toBe(label);
    expect(entry?.kind).toBe('onOff');
    expect(entry?.scopesFor.staff).toEqual(['all']);
    expect(entry?.scopesFor.portal).toEqual([]);
  });

  it('warns when one person may both enter and review a stock count', () => {
    const conflict = MAKER_CHECKER_CONFLICTS.find(
      (c) =>
        c.permissions.map(String).join() ===
        ['inventory.count.enter', 'inventory.count.manage'].join(),
    );
    expect(conflict?.message).toBe(
      'Entering and reviewing stock counts are normally kept separate.',
    );
  });
});
