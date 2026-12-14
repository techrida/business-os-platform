import { describe, expect, it } from 'vitest';
import { csvDocument } from '@/lib/csv';
describe('fixed asset export CSV', () => {
  it('quotes columns and neutralizes spreadsheet formula text', () => {
    expect(
      csvDocument([
        ['Number', 'Name'],
        ['FA-2083-001', '=SUM(1,2)'],
      ]),
    ).toContain("'=SUM(1,2)");
  });
});
