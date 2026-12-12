// CSV writing for report exports (unit C04). The cell rule is copied from apps/workspace/src/lib/csv.ts so
// both CSV writers (the VAT register and the report exports) behave the same.
import type { ReportColumn, ReportResult } from '@bos/contracts';

/**
 * One CSV cell, always quoted. A value a spreadsheet would run as a formula (it starts with = + - @, a tab or a CR, and
 * is not a plain number) gets a leading apostrophe, so text that came from a person or a file never executes when the
 * export is opened. Same rule as the VAT register exports.
 */
const BOM = String.fromCodePoint(0xfeff);

export function csvCell(value: string | null | undefined): string {
  let text = value ?? '';
  if (/^[\t\r]/.test(text) || (!/^-?\d+(?:\.\d+)?$/.test(text) && /^\s*[=+@-]/.test(text)))
    text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

/** Rows as a UTF-8 CSV with a byte-order mark (so Excel reads the encoding) and CRLF line ends. */
export function csvDocument(rows: readonly (readonly (string | null | undefined)[])[]): string {
  return `${BOM}${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** The header row (column labels) then one line per result row, cells in `columns` order. */
export function reportCsv(columns: readonly ReportColumn[], rows: ReportResult['rows']): string {
  return csvDocument([
    columns.map((c) => c.label),
    ...rows.map((row) =>
      columns.map((c) => {
        const value = row[c.key];
        return value === null || value === undefined ? '' : String(value);
      }),
    ),
  ]);
}
