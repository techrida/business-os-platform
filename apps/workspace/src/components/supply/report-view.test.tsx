import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { SupplyReportTable } from '@bos/contracts';

import { money, when } from '@/lib/kernel-format';

import { SupplyReportView } from './report-view';

const EXPORT = '/inventory/reports/export?name=x';
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const table: SupplyReportTable = {
  name: 'stock-valuation',
  title: 'Stock valuation',
  columns: [
    { key: 'item', label: 'Item', kind: 'text' },
    { key: 'qty', label: 'Quantity', kind: 'quantity' },
    { key: 'value', label: 'Value (NPR)', kind: 'money' },
    { key: 'on', label: 'Last movement', kind: 'date' },
    { key: 'share', label: 'Share', kind: 'percent' },
  ],
  rows: [{ item: 'ITM-1', qty: '4', value: '1500.00', on: '2026-12-01', share: '12.5' }],
  totals: null,
};

function render(t: SupplyReportTable, canSeeCost = true): string {
  return renderToStaticMarkup(
    <SupplyReportView table={t} exportHref={EXPORT} canSeeCost={canSeeCost} />,
  );
}

/** renderToStaticMarkup escapes text and attribute values; compare against the same escaping. */
const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

describe('SupplyReportView (S00)', () => {
  it('draws the table with formatted cells and the CSV link', () => {
    const html = render(table);
    expect(html).toContain('Stock valuation');
    expect(html).toMatch(new RegExp(`<a[^>]*href="${escapeRegExp(EXPORT)}"[^>]*>Export CSV</a>`));
    for (const column of table.columns) expect(html).toContain(escaped(column.label));
    expect(html).toContain(escaped(money('1500.00')));
    expect(html).toContain(escaped(when('2026-12-01', 'date')));
    expect(html).toContain('12.5%');
    expect(html).toContain('>4<');
  });

  it('hides money columns without the cost grant', () => {
    const html = render(table, false);
    expect(html).not.toContain('Value (NPR)');
    expect(html).not.toContain(escaped(money('1500.00')));
    expect(html).toContain('Quantity');
  });

  it('says so when there are no rows', () => {
    const html = render({ ...table, rows: [] });
    expect(html).toContain('Nothing to show for these filters.');
    expect(html).toContain('Export CSV');
  });

  it('adds a totals row and links a link column', () => {
    const html = render({
      ...table,
      columns: [
        { key: 'doc', label: 'Document', kind: 'link' },
        { key: 'value', label: 'Value (NPR)', kind: 'money' },
      ],
      rows: [{ doc: 'GRN-1', docHref: '/procurement/receipts/1', value: '1500.00' }],
      totals: { value: '1500.00' },
    });
    const foot = html.match(/<tfoot>[\s\S]*<\/tfoot>/)?.[0] ?? '';
    expect(foot).toContain('Total');
    expect(foot).toContain(escaped(money('1500.00')));
    expect(html).toContain('<a href="/procurement/receipts/1">GRN-1</a>');
  });
});
