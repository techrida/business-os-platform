import type { PayrollReportDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { payrollReportCsv } from './report-csv';

const REPORT: PayrollReportDto = {
  key: 'payroll_register',
  title: 'Payroll register',
  isExample: true,
  columns: [
    { key: 'employee', label: 'Employee', kind: 'text' },
    { key: 'net', label: 'Net pay', kind: 'money' },
  ],
  rows: [{ employee: '=1+1', net: '100.00' }],
  totals: { net: '100.00' },
};

describe('payroll report CSV (F32)', () => {
  it('W2 carries the not-reviewed line, header, rows and total', () => {
    const lines = payrollReportCsv(REPORT)
      .replace(/^\uFEFF/, '')
      .trimEnd()
      .split('\r\n');
    expect(lines[0]).toBe('"Not reviewed by an accountant"');
    expect(lines[1]).toBe('"Employee","Net pay"');
    expect(lines[2]).toBe(`"'=1+1","100.00"`);
    expect(lines[3]).toBe('"Total","100.00"');
  });
});
