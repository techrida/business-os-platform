// Pure bank statement CSV parser (P7 unit F18): dates, amounts, cells, duplicates and balances. No database.
import type { BankColumnMap, BankImportDateFormat, BankStatementPreviewRow } from '@bos/contracts';

export interface StatementProfile {
  columnMap: BankColumnMap;
  dateFormat: BankImportDateFormat;
  amountStyle: 'two_columns' | 'signed';
  headerRows: number;
}

export interface ParsedStatement {
  /** Status `new` or `error`; the service marks duplicates. */
  rows: BankStatementPreviewRow[];
  fromDate: string;
  toDate: string;
  openingBalance: string | null;
  closingBalance: string | null;
}

/** A file the whole parser refuses (422 STATEMENT_FILE_INVALID). */
export class StatementFileError extends Error {
  readonly code = 'STATEMENT_FILE_INVALID' as const;
}

export function parseStatement(_csv: string, _profile: StatementProfile): ParsedStatement {
  throw new Error('not implemented');
}

export function parseStatementDate(_value: string, _format: BankImportDateFormat): string | null {
  throw new Error('not implemented');
}

export function parseStatementAmount(_value: string): string | null {
  throw new Error('not implemented');
}

export function neutraliseCell(_value: string): string {
  throw new Error('not implemented');
}

export function dedupeHash(
  _row: {
    txnDate: string;
    debit: string;
    credit: string;
    reference: string | null;
    description: string;
  },
  _occurrence: number,
): string {
  throw new Error('not implemented');
}

export function balanceProblem(
  _rows: readonly BankStatementPreviewRow[],
  _opening: string | null,
  _closing: string | null,
): { line: number } | { expected: string; actual: string } | null {
  throw new Error('not implemented');
}
