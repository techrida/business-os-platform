import { describe, expect, it } from 'vitest';

import { SUPPLY_DOMAIN_EVENTS } from './supply.js';

const EXPECTED: readonly (readonly [type: string, entityType: string])[] = [
  ['purchase_order.issued', 'purchase_orders'],
  ['purchase_order.acknowledged', 'purchase_orders'],
  ['goods_receipt.confirmed', 'receipts'],
  ['delivery_order.dispatched', 'delivery_orders'],
  ['delivery_order.delivered', 'delivery_orders'],
  ['stock.adjusted', 'stock_adjustments'],
  ['stock.reorder_alert_opened', 'stock_reorder_alerts'],
  ['catalogue.item.changed', 'catalog_items'],
];

const UUID = '6f1c2a9e-1b7d-4c55-9a53-0d6f3e2b7a10';

function eventOf(type: string) {
  const event = SUPPLY_DOMAIN_EVENTS.find((e) => e.type === type);
  if (event === undefined) throw new Error(`no event ${type}`);
  return event;
}

describe('Supply domain events (P7)', () => {
  it("registers Supply's eight events, owned by supply, for webhooks", () => {
    expect(SUPPLY_DOMAIN_EVENTS.map((e) => e.type)).toEqual(EXPECTED.map(([type]) => type));
    for (const [type, entityType] of EXPECTED) {
      const event = eventOf(type);
      expect(event.owner, type).toBe('supply');
      expect(event.version, type).toBe(1);
      expect(event.webhook, type).toBe(true);
      expect(event.entityType, type).toBe(entityType);
    }
  });

  it('a payload refuses an extra field and an empty object', () => {
    expect(SUPPLY_DOMAIN_EVENTS).toHaveLength(8);
    for (const event of SUPPLY_DOMAIN_EVENTS) {
      expect(event.payload.safeParse({}).success, event.type).toBe(false);
    }
    const issued = {
      purchaseOrderId: UUID,
      number: 'PO-1',
      versionNo: 1,
      vendorId: UUID,
      currency: 'NPR',
      total: '100.00',
    };
    const po = eventOf('purchase_order.issued').payload;
    expect(po.safeParse(issued).success).toBe(true);
    expect(po.safeParse({ ...issued, unitCost: '1.00' }).success).toBe(false);
    const item = eventOf('catalogue.item.changed').payload;
    expect(item.safeParse({ itemId: UUID, code: 'ITM-1', change: 'price_added' }).success).toBe(
      true,
    );
    expect(item.safeParse({ itemId: UUID, code: 'ITM-1', change: 'deleted' }).success).toBe(false);
  });
});
