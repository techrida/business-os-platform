// Unit C04 rules: the age bands (AC-6) and the CSV cell/document writers the export copies from
// apps/workspace/src/lib/csv.ts.
import { describe, expect, it } from 'vitest';

import { approvalAgeBand } from './definitions/approval-aging';
import { csvCell, csvDocument, reportCsv } from './report-csv';

const BOM = String.fromCodePoint(0xfeff);

describe('approval age bands', () => {
  it('age bands split at exactly 24 and 72 hours', () => {
    expect(approvalAgeBand('23.99')).toBe('under_24h');
    expect(approvalAgeBand('24.00')).toBe('h24_72');
    expect(approvalAgeBand('71.99')).toBe('h24_72');
    expect(approvalAgeBand('72.00')).toBe('over_72h');
  });
});

describe('CSV writing', () => {
  it('CSV cells are quoted and formulas are neutralised', () => {
    expect(csvCell('=SUM(A1)')).toBe('"\'=SUM(A1)"');
    expect(csvCell('-12.50')).toBe('"-12.50"');
    expect(csvCell('a"b')).toBe('"a""b"');
    const document = csvDocument([['Document'], ['Q-1']]);
    expect(document.startsWith(BOM)).toBe(true);
    expect(document.endsWith('\r\n')).toBe(true);
  });

  it('reportCsv writes labels then rows in column order', () => {
    const csv = reportCsv(
      [
        { key: 'document', label: 'Document', kind: 'text' },
        { key: 'amount', label: 'Amount (NPR)', kind: 'money' },
      ],
      [{ document: 'Q-1', amount: null }],
    );
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('"Document","Amount (NPR)"');
    expect(lines[1]).toBe('"Q-1",""');
  });
});
