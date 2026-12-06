import { describe, expect, it } from 'vitest';

import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, type RoleKey } from './authz.js';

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

/** The Supply keys each staff role holds by default (names/supply/keys.md 1.2), all at scope 'all'. */
const ROLE_SUPPLY_GRANTS: Readonly<Record<string, readonly string[]>> = {
  management: [
    'catalogue.read',
    'catalogue.price.write',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.report.read',
    'procurement.report.read',
  ],
  finance: [
    'catalogue.read',
    'catalogue.write',
    'catalogue.price.write',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.report.read',
    'procurement.report.read',
  ],
  accountant: [
    'catalogue.read',
    'catalogue.write',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.adjustment.request',
    'inventory.count.manage',
    'inventory.report.read',
    'procurement.report.read',
  ],
  sales: ['catalogue.read', 'inventory.stock.read', 'inventory.return.manage'],
  marketing: ['catalogue.read'],
  pmo: [
    'catalogue.read',
    'inventory.stock.read',
    'inventory.delivery.prepare',
    'inventory.delivery.acknowledge',
    'inventory.return.manage',
  ],
  operations_head: [
    'catalogue.read',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.warehouse.manage',
    'inventory.count.manage',
    'inventory.report.read',
    'procurement.report.read',
  ],
  procurement: [
    'catalogue.read',
    'catalogue.write',
    'inventory.stock.read',
    'inventory.return.manage',
    'inventory.reorder.manage',
    'inventory.report.read',
    'procurement.report.read',
  ],
  warehouse: [
    'catalogue.read',
    'inventory.stock.read',
    'inventory.stock.move',
    'inventory.delivery.prepare',
    'inventory.delivery.dispatch',
    'inventory.delivery.acknowledge',
    'inventory.count.enter',
    'inventory.reorder.manage',
    'inventory.report.read',
  ],
  operations_officer: ['catalogue.read', 'inventory.stock.read', 'inventory.delivery.prepare'],
  hr: ['catalogue.read'],
};

function grantOf(role: RoleKey, key: string): string | undefined {
  return (DEFAULT_ROLE_PERMISSIONS[role] as Readonly<Record<string, string | undefined>>)[key];
}

function supplyKeysOf(role: RoleKey): string[] {
  return SUPPLY_KEYS.filter((key) => grantOf(role, key) !== undefined);
}

describe('Supply permissions (P7)', () => {
  it('lists the 17 Supply keys once each, together and in order', () => {
    const permissions = PERMISSIONS as readonly string[];
    let previous = -1;
    for (const key of SUPPLY_KEYS) {
      expect(
        permissions.filter((p) => p === key),
        key,
      ).toHaveLength(1);
      const index = permissions.indexOf(key);
      if (previous !== -1) expect(index, key).toBe(previous + 1);
      previous = index;
    }
  });

  it.each(Object.entries(ROLE_SUPPLY_GRANTS))(
    'gives %s exactly its Supply grants',
    (role, keys) => {
      expect(supplyKeysOf(role as RoleKey)).toEqual(keys);
      for (const key of keys) expect(grantOf(role as RoleKey, key), key).toBe('all');
    },
  );

  it('gives the Founder every Supply key and the portal roles none', () => {
    for (const key of SUPPLY_KEYS) expect(grantOf('founder', key), key).toBe('all');
    for (const role of ['customer_user', 'customer_admin', 'vendor_user'] as const) {
      expect(supplyKeysOf(role), role).toEqual([]);
    }
  });

  it('does not let the Operations Head act on approvals', () => {
    expect(grantOf('operations_head', 'approvals.requests.act')).toBeUndefined();
  });
});
