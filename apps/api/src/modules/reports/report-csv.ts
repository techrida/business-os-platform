import type { ReportColumn, ReportResult } from '@bos/contracts';

import { csvCell } from '../../platform/audit/audit-export';

export { csvCell };

const BOM = String.fromCodePoint(0xfeff);

/** Rows as a UTF-8 CSV with a byte-order mark (so Excel reads the encoding) and CRLF line ends. */
export function csvDocument(rows: readonly (readonly (string | null | undefined)[])[]): string {
  return `${BOM}${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function reportCsv(columns: readonly ReportColumn[], rows: ReportResult['rows']): string {
  return csvDocument([
    columns.map((c) => c.label),
    ...rows.map((r) =>
      columns.map((c) => {
        const v = r[c.key];
        return v === null || v === undefined ? '' : String(v);
      }),
    ),
  ]);
}
