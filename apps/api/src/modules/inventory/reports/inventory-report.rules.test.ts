import { describe, expect, it } from 'vitest';

import { INVENTORY_REPORT_NAMES } from '@bos/contracts';

import {
  INVENTORY_GROUP,
  INVENTORY_REPORTS,
  allocateValue,
  onlyVisible,
  percent1,
  quantityText,
  reportCsv,
  reportMeta,
  visibleColumns,
} from './inventory-report.rules';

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

  it.each([
    ['valuation', ['valueNpr']],
    ['returns', ['valueNpr', 'billedNpr', 'unbilledNpr']],
  ] as const)('hides cost columns without the grant for %s', (name, costKeys) => {
    const meta = INVENTORY_REPORTS.find((report) => report.name === name)!;
    const hidden = visibleColumns(meta, false);
    const shown = visibleColumns(meta, true);
    const hiddenCostKeys: readonly string[] = costKeys;
    expect(hidden.some((column) => hiddenCostKeys.includes(column.key))).toBe(false);
    expect(shown.map((column) => column.key)).toEqual(meta.columns.map((column) => column.key));
  });

  it('keeps hrefs for visible links and removes hidden keys', () => {
    const valuation = INVENTORY_REPORTS.find((report) => report.name === 'valuation')!;
    const columns = visibleColumns(valuation, false);
    const rows = onlyVisible(
      [{ item: 'CAB', itemHref: '/inventory/items/cab', valueNpr: '100.00', leaked: 'secret' }],
      columns,
    );

    expect(rows[0]).toMatchObject({ item: 'CAB', itemHref: '/inventory/items/cab' });
    expect(rows[0]).not.toHaveProperty('valueNpr');
    expect(rows[0]).not.toHaveProperty('leaked');
  });

  it.each([
    { value: '1320.00', quantities: ['7', '5'], expected: ['770.00', '550.00'] },
    {
      value: '100.00',
      quantities: ['1', '1', '1'],
      expected: ['33.33', '33.33', '33.34'],
    },
    { value: '0.00', quantities: ['0'], expected: ['0.00'] },
  ])('allocates an item value over warehouses so the parts sum ($value)', ({
    value,
    quantities,
    expected,
  }) => {
    expect(allocateValue(value, quantities)).toEqual(expected);
  });

  it('CSV guards formulas and uses labels', () => {
    expect(
      reportCsv([{ key: 'a', label: 'Vendor', kind: 'text' }], [
        { a: '=SUM(1)' },
        { a: null },
      ]),
    ).toBe('\uFEFF"Vendor"\r\n"\'=SUM(1)"\r\n""\r\n');
  });

  it('formats quantity text and percentages', () => {
    expect(quantityText('4.5000')).toBe('4.5');
    expect(percent1('1', '14')).toBe('7.1');
    expect(percent1('0', '0')).toBeNull();
  });
});
