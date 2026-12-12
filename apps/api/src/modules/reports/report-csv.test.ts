// Real pure functions; no fakes. Run: pnpm --filter @bos/api exec vitest run src/modules/reports/report-csv.test.ts
import { expect, it } from 'vitest';
import { approvalAgeBand } from './definitions/approval-aging';
import { csvCell, csvDocument, reportCsv } from './report-csv';

it('age bands split at exactly 24 and 72 hours', () => {
  expect(['23.99', '24.00', '71.99', '72.00'].map(approvalAgeBand)).toEqual([
    'under_24h',
    'h24_72',
    'h24_72',
    'over_72h',
  ]);
});
it('CSV cells are quoted and formulas are neutralised', () => {
  expect(csvCell('=SUM(A1)')).toBe('"\'=SUM(A1)"');
  expect(csvCell('-12.50')).toBe('"-12.50"');
  expect(csvCell('a"b')).toBe('"a""b"');
  for (const text of ['+cmd', '@cmd', '-cmd', ' =cmd', '\tcmd', '\rcmd'])
    expect(csvCell(text)).toBe(`"'${text}"`);
  expect(csvDocument([['a']])).toBe('\ufeff"a"\r\n');
});
it('reportCsv writes labels then rows in column order', () => {
  expect(
    reportCsv(
      [
        { key: 'document', label: 'Document', kind: 'text' },
        { key: 'amountNpr', label: 'Amount (NPR)', kind: 'money' },
      ],
      [{ amountNpr: null, document: 'Q-1' }],
    ),
  ).toBe('\ufeff"Document","Amount (NPR)"\r\n"Q-1",""\r\n');
});
