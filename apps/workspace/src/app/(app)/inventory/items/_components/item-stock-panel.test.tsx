import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['warehouse'] } as Session;
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn(() => Promise.resolve(session)) }));
const held = vi.hoisted(() => ({ grants: new Set<string>() }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(held.grants),
  hasGrant: (grants: Set<string>, permission: string) => grants.has(permission),
}));
const api = vi.hoisted(() => ({ getItemAvailability: vi.fn(), listStockMovements: vi.fn() }));
vi.mock('@/lib/api-stock', () => ({ ...api, listStock: vi.fn() }));

const { ItemStockPanel } = await import('./item-stock-panel');
const { ItemRecentMovements } = await import('./item-recent-movements');

const ITEM = '11111111-1111-4111-8111-111111111111';
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[\s\u00a0\u202f]+/g, ' ');
const html = (element: ReactElement | null) =>
  element === null ? '' : renderToStaticMarkup(element);
const zero = { onHand: '0.0000', reserved: '0.0000', available: '0.0000', onOrder: '0.0000' };
const warehouse = (
  code: string,
  name: string,
  onHand: string,
  reserved: string,
  available: string,
) => ({
  warehouseId: `${code === 'W1' ? '2' : '3'}2222222-2222-4222-8222-222222222222`,
  warehouseCode: code,
  warehouseName: name,
  onHand,
  reserved,
  available,
  onOrder: '0.0000',
});
const movement = {
  id: '44444444-4444-4444-8444-444444444444',
  movementSeq: 1,
  occurredOn: '2026-12-06',
  createdAt: '2026-12-06T10:00:00.000Z',
  movementType: 'receipt',
  sourceType: 'receipt',
  sourceId: '55555555-5555-4555-8555-555555555555',
  sourceNumber: 'RCV-001',
  itemId: ITEM,
  itemCode: 'CAB',
  itemName: 'Cable',
  warehouseCode: 'W1',
  locationCode: 'MAIN',
  batchNo: null,
  quantity: '10.0000',
  runningQuantity: '10.0000',
  createdByName: 'Staff One',
};

beforeEach(() => {
  vi.clearAllMocks();
  held.grants = new Set(['inventory.stock.read']);
  api.getItemAvailability.mockResolvedValue({
    itemId: ITEM,
    warehouses: [
      warehouse('W1', 'Main store', '8.0000', '3.0000', '5.0000'),
      warehouse('W2', 'Branch', '3.0000', '0.0000', '3.0000'),
    ],
    totals: { onHand: '11.0000', reserved: '3.0000', available: '8.0000', onOrder: '0.0000' },
  });
  api.listStockMovements.mockResolvedValue({
    items: [movement, { ...movement, id: '66666666-6666-4666-8666-666666666666', movementSeq: 2 }],
    total: 2,
  });
});

describe('the item stock sections', () => {
  it('shows stock by warehouse with a total, the empty state, and nothing for a service', async () => {
    const out = html(await ItemStockPanel({ itemId: ITEM, itemType: 'stock' }));
    const text = visible(out);
    expect(text).toContain('Stock by warehouse');
    expect(text).toContain('W1 Main store');
    expect(out).toMatch(/<th[^>]*>Total<\/th><td[^>]*>11<\/td><td[^>]*>3<\/td><td[^>]*>8<\/td>/);
    expect(out).toContain(`href="/inventory/movements?itemId=${ITEM}"`);
    expect(text).toContain('All movements');

    api.getItemAvailability.mockResolvedValue({ itemId: ITEM, warehouses: [], totals: zero });
    expect(visible(html(await ItemStockPanel({ itemId: ITEM, itemType: 'stock' })))).toContain(
      'No stock yet',
    );

    expect(await ItemStockPanel({ itemId: ITEM, itemType: 'service' })).toBeNull();
    expect(await ItemRecentMovements({ itemId: ITEM, itemType: 'service' })).toBeNull();

    const recent = html(await ItemRecentMovements({ itemId: ITEM, itemType: 'stock' }));
    expect(recent).toMatch(/<th[^>]*>Balance<\/th>/);
    expect(api.listStockMovements).toHaveBeenCalledWith(session, {
      itemId: ITEM,
      limit: 10,
      offset: 0,
    });

    held.grants = new Set();
    expect(visible(html(await ItemStockPanel({ itemId: ITEM, itemType: 'stock' })))).toContain(
      'Your roles do not include stock levels.',
    );
    expect(await ItemRecentMovements({ itemId: ITEM, itemType: 'stock' })).toBeNull();
  });
});
