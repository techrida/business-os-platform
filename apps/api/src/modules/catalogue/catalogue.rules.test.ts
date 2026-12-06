// Unit test of the catalogue rules. No database.
// Run: pnpm --filter @bos/api exec vitest run src/modules/catalogue/catalogue.rules.test.ts
import { describe, expect, it } from 'vitest';

import { COST_COLUMNS_BY_TABLE } from '../../platform/audit/cost-redaction';
import {
  checkItemShape,
  ITEM_AUDIT_ENTITY,
  itemAuditImage,
  kindOf,
  priceInForce,
  type ItemRow,
  type ShapeInput,
} from './catalogue.rules';

const CATEGORY = '11111111-1111-4111-8111-111111111111';
const stock: ShapeInput = {
  itemType: 'stock',
  tracking: 'serial',
  hsCode: '8471',
  categoryId: CATEGORY,
  standardCost: null,
};

describe('catalogue rules', () => {
  it('checks the item shape and picks the price in force', () => {
    expect(checkItemShape(stock)).toBeNull();
    expect(checkItemShape({ ...stock, itemType: 'non_stock' })).toBe(
      'Only stock items can track serial numbers or batches.',
    );
    expect(checkItemShape({ ...stock, categoryId: null })).toBe(
      'Choose a category for a stock item.',
    );
    expect(checkItemShape({ ...stock, itemType: 'service', tracking: 'none' })).toBe(
      'A service has no HS code.',
    );
    expect(checkItemShape({ ...stock, standardCost: '10.00' })).toBe(
      "A stock item's cost comes from its stock, not a standard cost.",
    );

    const prices = [
      { currency: 'NPR', unitPrice: '100.00', effectiveFrom: '2026-01-01' },
      { currency: 'NPR', unitPrice: '120.00', effectiveFrom: '2026-06-01' },
    ];
    expect(priceInForce(prices, 'NPR', '2026-05-31')).toEqual({
      currency: 'NPR',
      unitPrice: '100.00',
    });
    expect(priceInForce(prices, 'NPR', '2026-06-01')).toEqual({
      currency: 'NPR',
      unitPrice: '120.00',
    });
    expect(priceInForce(prices, 'USD', '2026-06-01')).toBeNull();

    expect(kindOf('service')).toBe('service');
    expect(kindOf('non_stock')).toBe('goods');
  });
});

describe('itemAuditImage', () => {
  it('names the cost under the column the audit redaction strips', () => {
    const row = { id: 'x', code: 'SRV', standardCost: '500.00' } as unknown as ItemRow;
    const image = itemAuditImage(row);
    expect(image).not.toHaveProperty('standardCost');
    for (const key of COST_COLUMNS_BY_TABLE.get(ITEM_AUDIT_ENTITY)?.keys ?? ['missing'])
      expect(image[key]).toBe('500.00');
  });
});
