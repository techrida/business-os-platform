// Pure bank statement CSV parser (P7 unit F18): dates, amounts, cells, duplicates and balances. No database.
import { createHash } from 'node:crypto';

import {
  BANK_STATEMENT_MAX_LINES,
  type BankColumnMap,
  type BankImportDateFormat,
  type BankStatementPreviewRow,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';

import {
  PartyImportFileError,
  parseCsv,
  startsLikeFormula,
} from '../../party-imports/party-import.rules';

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

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function isoDate(year: number, month: number, day: number): string | null {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseStatementDate(value: string, format: BankImportDateFormat): string | null {
  if (format === 'YYYY-MM-DD') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (match === null) return null;
    return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  if (format === 'DD/MM/YYYY' || format === 'MM/DD/YYYY') {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
    if (match === null) return null;
    const first = Number(match[1]);
    const second = Number(match[2]);
    const year = Number(match[3]);
    return format === 'DD/MM/YYYY' ? isoDate(year, second, first) : isoDate(year, first, second);
  }
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(value);
  if (match === null) return null;
  const month = MONTHS[(match[2] ?? '').toLowerCase()];
  if (month === undefined) return null;
  return isoDate(Number(match[3]), month, Number(match[1]));
}

export function parseStatementAmount(value: string): string | null {
  const compact = value.trim().replaceAll(',', '').replace(/\s+/g, '');
  if (compact === '') return '0.00';
  let text = compact;
  let negative = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return null;
  if (negative && text.startsWith('-')) return null;
  const amount = new Dec(negative ? `-${text}` : text);
  return amount.isZero() ? '0.00' : amount.toFixed(2);
}

export function neutraliseCell(value: string): string {
  return startsLikeFormula(value) ? `'${value}` : value;
}

export function dedupeHash(
  row: {
    txnDate: string;
    debit: string;
    credit: string;
    reference: string | null;
    description: string;
  },
  occurrence: number,
): string {
  return createHash('sha256')
    .update(
      `${row.txnDate}\n${row.debit}\n${row.credit}\n${row.reference ?? ''}\n${row.description}\n${occurrence}`,
    )
    .digest('hex');
}

function inChronologicalOrder<T extends { txnDate: string | null }>(
  rows: readonly T[],
): readonly T[] {
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (first === undefined || last === undefined) return rows;
  return (first.txnDate ?? '') > (last.txnDate ?? '') ? [...rows].reverse() : rows;
}

export function parseStatement(csv: string, profile: StatementProfile): ParsedStatement {
  // A control character cannot be stored and is never part of a bank description: refuse the file.
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(csv))
    throw new StatementFileError(
      'The file contains control characters. Re-save it as plain CSV UTF-8.',
    );
  let table: string[][];
  try {
    table = parseCsv(csv);
  } catch (error) {
    if (error instanceof PartyImportFileError)
      throw new StatementFileError(`The statement file could not be read: ${error.message}`);
    throw error;
  }
  const data = table
    .slice(profile.headerRows)
    .filter((record) => record.some((cell) => (cell ?? '').trim() !== ''));
  if (data.length === 0) throw new StatementFileError('The file has no statement lines');
  if (data.length > BANK_STATEMENT_MAX_LINES)
    throw new StatementFileError('The file has more than 5,000 lines. Split it by month.');

  const map = profile.columnMap;
  const cell = (record: string[], index: number | undefined): string => {
    if (index === undefined) return '';
    return (record[index] ?? '').trim().replace(/\s+/g, ' ');
  };
  const rows: BankStatementPreviewRow[] = [];
  for (let i = 0; i < data.length; i++) {
    const record = data[i] ?? [];
    const line = profile.headerRows + i + 1;
    const errors: string[] = [];

    const txnDate = parseStatementDate(cell(record, map.txnDate), profile.dateFormat);
    if (txnDate === null) errors.push(`Line ${line}: the date is not ${profile.dateFormat}`);

    let valueDate: string | null = null;
    if (map.valueDate !== undefined) {
      const raw = cell(record, map.valueDate);
      if (raw !== '') {
        valueDate = parseStatementDate(raw, profile.dateFormat);
        if (valueDate === null)
          errors.push(`Line ${line}: the value date is not ${profile.dateFormat}`);
      }
    }

    const description = neutraliseCell(cell(record, map.description));
    if (description === '') errors.push(`Line ${line}: the description is empty`);

    const referenceRaw = cell(record, map.reference);
    const reference =
      map.reference !== undefined && referenceRaw !== '' ? neutraliseCell(referenceRaw) : null;

    let debit = '0.00';
    let credit = '0.00';
    let amountError = false;
    if (profile.amountStyle === 'two_columns') {
      const parsedDebit = parseStatementAmount(cell(record, map.debit));
      const parsedCredit = parseStatementAmount(cell(record, map.credit));
      if (parsedDebit === null || parsedCredit === null) {
        errors.push(`Line ${line}: the amount is not a number`);
        amountError = true;
      } else {
        debit = parsedDebit;
        credit = parsedCredit;
        if (new Dec(debit).lt(0) || new Dec(credit).lt(0)) {
          errors.push(`Line ${line}: money out and money in are written without a minus sign`);
          amountError = true;
        }
      }
    } else {
      const parsedAmount = parseStatementAmount(cell(record, map.amount));
      if (parsedAmount === null) {
        errors.push(`Line ${line}: the amount is not a number`);
        amountError = true;
      } else {
        const amount = new Dec(parsedAmount);
        if (amount.lt(0)) {
          debit = amount.abs().toFixed(2);
          credit = '0.00';
        } else {
          debit = '0.00';
          credit = amount.toFixed(2);
        }
      }
    }
    if (!amountError) {
      const debitValue = new Dec(debit);
      const creditValue = new Dec(credit);
      if (debitValue.isZero() && creditValue.isZero()) errors.push(`Line ${line}: no amount`);
      else if (!debitValue.isZero() && !creditValue.isZero())
        errors.push(`Line ${line}: a line is money out or money in, not both`);
    }

    let balance: string | null = null;
    if (map.balance !== undefined) {
      const raw = cell(record, map.balance);
      if (raw !== '') {
        balance = parseStatementAmount(raw);
        if (balance === null) errors.push(`Line ${line}: the balance is not a number`);
      }
    }

    rows.push({
      line,
      txnDate,
      valueDate,
      description,
      reference,
      debit,
      credit,
      balance,
      dedupeHash: '',
      status: errors.length > 0 ? 'error' : 'new',
      errors,
    });
  }

  const occurrences = new Map<string, number>();
  for (const row of rows) {
    if (row.status === 'error' || row.txnDate === null) continue;
    const key = `${row.txnDate}|${row.debit}|${row.credit}|${row.reference ?? ''}|${row.description}`;
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    row.dedupeHash = dedupeHash(
      {
        txnDate: row.txnDate,
        debit: row.debit,
        credit: row.credit,
        reference: row.reference,
        description: row.description,
      },
      occurrence,
    );
  }

  const ok = rows.filter(
    (row): row is BankStatementPreviewRow & { txnDate: string } =>
      row.status !== 'error' && row.txnDate !== null,
  );
  if (ok.length === 0) throw new StatementFileError('The file has no statement lines');
  const dates = ok.map((row) => row.txnDate).sort();
  const fromDate = dates[0]!;
  const toDate = dates[dates.length - 1]!;

  let openingBalance: string | null = null;
  let closingBalance: string | null = null;
  if (map.balance !== undefined && ok.every((row) => row.balance !== null)) {
    const ordered = inChronologicalOrder(ok);
    const first = ordered[0]!;
    const last = ordered[ordered.length - 1]!;
    openingBalance = new Dec(first.balance!).minus(first.credit).plus(first.debit).toFixed(2);
    closingBalance = new Dec(last.balance!).toFixed(2);
  }

  return { rows, fromDate, toDate, openingBalance, closingBalance };
}

export function balanceProblem(
  rows: readonly BankStatementPreviewRow[],
  opening: string | null,
  closing: string | null,
): { line: number } | { expected: string; actual: string } | null {
  const ok = rows.filter((row) => row.status !== 'error');
  if (ok.length === 0) return null;
  const ordered = inChronologicalOrder(ok);
  if (ok.every((row) => row.balance !== null)) {
    for (let i = 1; i < ordered.length; i++) {
      const previous = ordered[i - 1]!;
      const current = ordered[i]!;
      const expected = new Dec(previous.balance!).plus(current.credit).minus(current.debit);
      if (!expected.eq(new Dec(current.balance!))) return { line: current.line };
    }
  }
  if (opening !== null && closing !== null) {
    let balance = new Dec(opening);
    for (const row of ok) balance = balance.plus(row.credit).minus(row.debit);
    if (!balance.eq(new Dec(closing))) return { expected: closing, actual: balance.toFixed(2) };
  }
  return null;
}
