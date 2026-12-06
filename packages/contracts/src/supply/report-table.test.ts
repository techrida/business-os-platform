import { describe, expect, it } from 'vitest';

import { SupplyReportTableSchema } from './report-table.js';

const table = {
  name: 'stock-valuation',
  title: 'Stock valuation',
  columns: [
    { key: 'item', label: 'Item', kind: 'text' },
    { key: 'value', label: 'Value (NPR)', kind: 'money' },
  ],
  rows: [
    { item: 'ITM-1', value: '1500.00' },
    { item: 'ITM-2', value: null },
  ],
  totals: { value: '1500.00' },
};

describe('SupplyReportTableSchema (P7)', () => {
  it('accepts a report table and refuses a bad one', () => {
    expect(SupplyReportTableSchema.safeParse(table).success).toBe(true);
    expect(SupplyReportTableSchema.safeParse({ ...table, totals: null }).success).toBe(true);
    expect(
      SupplyReportTableSchema.safeParse({
        ...table,
        columns: [{ key: 'value', label: 'Value', kind: 'currency' }],
      }).success,
    ).toBe(false);
    expect(SupplyReportTableSchema.safeParse({ ...table, rows: [{ item: 5 }] }).success).toBe(
      false,
    );
    expect(SupplyReportTableSchema.safeParse({ ...table, cost: '1.00' }).success).toBe(false);
  });
});
