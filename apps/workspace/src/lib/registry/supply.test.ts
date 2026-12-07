import { describe, expect, it } from 'vitest';

import {
  SUPPLY_INBOX_TYPES,
  SUPPLY_NAV,
  SUPPLY_NAV_TABS,
  SUPPLY_QUICK_ACTIONS,
  SUPPLY_SETTINGS,
} from './supply';

describe('Supply registry (S00)', () => {
  it('declares the four inventory entries, hidden until their pages ship', () => {
    expect(
      SUPPLY_NAV.map(({ id, label, href, icon, order }) => ({ id, label, href, icon, order })),
    ).toEqual([
      { id: 'supply.stock', label: 'Stock', href: '/inventory/stock', icon: 'layers', order: 10 },
      {
        id: 'supply.delivery-orders',
        label: 'Delivery orders',
        href: '/inventory/deliveries',
        icon: 'briefcase',
        order: 30,
      },
      {
        id: 'supply.stock-tasks',
        label: 'Stock tasks',
        href: '/inventory/adjustments',
        icon: 'list-checks',
        order: 40,
      },
      {
        id: 'supply.items',
        label: 'Items',
        href: '/inventory/items',
        icon: 'file-text',
        order: 50,
      },
    ]);
    for (const entry of SUPPLY_NAV) {
      // Items shipped with S20 and Stock with S23; the other entries wait for their pages.
      const shipped = entry.id === 'supply.items' || entry.id === 'supply.stock';
      expect(entry.phase, entry.id).toBe(shipped ? 'P7' : 'later');
      expect(entry.group, entry.id).toBe('inventory');
    }
  });

  it('declares the twelve tabs, Items (S20), Warehouses (S21), On hand and Movements (S23) ready', () => {
    const tab = (
      id: string,
      entry: string,
      label: string,
      href: string,
      order: number,
      permission: string,
      ready = false,
    ) => ({ id, entry, label, href, order, permission, ready });
    expect(SUPPLY_NAV_TABS).toEqual([
      tab(
        'supply.stock.on-hand',
        'supply.stock',
        'On hand',
        '/inventory/stock',
        10,
        'inventory.stock.read',
        true,
      ),
      tab(
        'supply.stock.movements',
        'supply.stock',
        'Movements',
        '/inventory/movements',
        20,
        'inventory.stock.read',
        true,
      ),
      tab(
        'supply.stock.serials',
        'supply.stock',
        'Serials and batches',
        '/inventory/serials',
        30,
        'inventory.stock.read',
      ),
      tab(
        'supply.stock.reorder',
        'supply.stock',
        'Reorder',
        '/inventory/reorder',
        40,
        'inventory.reorder.manage',
      ),
      tab(
        'supply.delivery-orders.all',
        'supply.delivery-orders',
        'Delivery orders',
        '/inventory/deliveries',
        10,
        'inventory.stock.read',
      ),
      tab(
        'supply.stock-tasks.adjustments',
        'supply.stock-tasks',
        'Adjustments',
        '/inventory/adjustments',
        10,
        'inventory.stock.read',
      ),
      tab(
        'supply.stock-tasks.counts',
        'supply.stock-tasks',
        'Counts',
        '/inventory/counts',
        20,
        'inventory.stock.read',
      ),
      tab(
        'supply.stock-tasks.transfers',
        'supply.stock-tasks',
        'Transfers',
        '/inventory/transfers',
        30,
        'inventory.stock.read',
      ),
      tab(
        'supply.stock-tasks.returns',
        'supply.stock-tasks',
        'Returns',
        '/inventory/returns',
        40,
        'inventory.stock.read',
      ),
      tab(
        'supply.stock-tasks.issues',
        'supply.stock-tasks',
        'Issues',
        '/inventory/issues',
        50,
        'inventory.stock.read',
      ),
      tab(
        'supply.items.items',
        'supply.items',
        'Items',
        '/inventory/items',
        10,
        'catalogue.read',
        true,
      ),
      tab(
        'supply.items.warehouses',
        'supply.items',
        'Warehouses',
        '/settings/inventory/warehouses',
        20,
        'inventory.warehouse.manage',
        true,
      ),
    ]);
    const entries = new Set(SUPPLY_NAV.map((e) => e.id));
    for (const t of SUPPLY_NAV_TABS) expect(entries.has(t.entry), t.id).toBe(true);
  });

  it('declares the three inventory settings sections', () => {
    expect(SUPPLY_SETTINGS).toEqual([
      {
        id: 'inventory-warehouses',
        label: 'Warehouses',
        href: '/settings/inventory/warehouses',
        icon: 'building',
        description: 'Warehouses and the locations inside them.',
        permission: 'inventory.warehouse.manage',
        ready: true,
        group: 'inventory',
        order: 10,
      },
      {
        id: 'inventory-categories',
        label: 'Item categories',
        href: '/settings/inventory/categories',
        icon: 'layers',
        description: 'Groups of items that share accounts and reports.',
        permission: 'catalogue.write',
        ready: true,
        group: 'inventory',
        order: 20,
      },
      {
        id: 'inventory-rules',
        label: 'Stock rules',
        href: '/settings/inventory/rules',
        icon: 'settings',
        description: 'Who approves stock adjustments and how counts are done.',
        permission: 'admin.settings.write',
        ready: true,
        group: 'inventory',
        order: 30,
      },
    ]);
    expect(SUPPLY_QUICK_ACTIONS).toEqual([]);
    expect(SUPPLY_INBOX_TYPES).toEqual([]);
  });
});
