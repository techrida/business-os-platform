import { describe, expect, it } from 'vitest';

import { INVENTORY_REPORT_NAMES } from '@bos/contracts';

import { INVENTORY_GROUP, INVENTORY_REPORTS, reportMeta } from './inventory-report.rules';

describe('inventory report rules (P7 S37)', () => {
  it('lists nine reports with the catalogue titles', () => {
    expect(INVENTORY_REPORTS.map((report) => report.name)).toEqual(INVENTORY_REPORT_NAMES);
    expect(
      INVENTORY_REPORTS.map(({ key, title, definition }) => [key, title, definition]),
    ).toEqual([
      [
        'stock_valuation',
        'Stock valuation',
        'Quantity and value of stock by item and warehouse, as of a date.',
      ],
      ['stock_movements', 'Stock movements', 'Every stock movement in a period.'],
      [
        'stock_serials',
        'Serial numbers',
        'Every serial-tracked unit with its status and place.',
      ],
      ['stock_batches', 'Batches', 'Every batch with its quantity and expiry date.'],
      [
        'stock_deliveries',
        'Deliveries',
        'Delivery orders dispatched and delivered in a period.',
      ],
      [
        'stock_returns',
        'Returns',
        'Customer returns and returns to vendors in a period.',
      ],
      [
        'stock_warranty',
        'Warranty ending',
        'Delivered units whose customer or vendor warranty ends soon.',
      ],
      [
        'stock_counts',
        'Stock counts',
        'Each count with its variance in quantity, value and percent.',
      ],
      [
        'stock_reorder',
        'Reorder',
        'Items at or below their minimum, with quantity on order.',
      ],
    ]);
    expect(INVENTORY_GROUP).toEqual({ key: 'inventory', heading: 'Inventory', order: 50 });
    expect(reportMeta('valuation')).toEqual(INVENTORY_REPORTS[0]);
  });
});
