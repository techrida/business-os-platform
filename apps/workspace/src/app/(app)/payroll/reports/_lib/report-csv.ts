import type { PayrollReportDto } from '@bos/contracts';

import { csvDocument } from '@/lib/csv';

export function payrollReportCsv(report: PayrollReportDto): string {
  const rows: (string | null)[][] = [];
  if (report.isExample) rows.push(['Not reviewed by an accountant']);
  rows.push(report.columns.map((column) => column.label));
  for (const row of report.rows) {
    rows.push(report.columns.map((column) => row[column.key] ?? ''));
  }
  rows.push([
    'Total',
    ...report.columns.slice(1).map((column) => report.totals[column.key] ?? ''),
  ]);
  return csvDocument(rows);
}
