import { BANK_FILE_FORMAT_LABEL, type Currency } from '@bos/contracts';

import type { GeneratedFile } from '../../../platform/documents/documents.service';

export interface BankFileLine {
  payoutId: string;
  payeeName: string;
  payeeBankLast4: string;
  amount: string;
  currency: Currency;
  paidOn: string;
  reference: string | null;
}

export interface BankFileInput {
  batchNumber: string;
  /** The number this export will get (the batch's export_count after it). */
  exportCount: number;
  formatConfirmed: boolean;
  lines: readonly BankFileLine[];
}

export const BANK_FILE_HEADER = [
  'Batch',
  'Line',
  'Payee',
  'Payee account (last 4)',
  'Amount',
  'Currency',
  'Paid on',
  'Reference',
  'Payment ID',
] as const;

const LAST4 = /^[A-Za-z0-9]{4}$/;

/**
 * Copied from `apps/workspace/src/lib/csv.ts:8-13` (the API cannot import workspace files):
 * always quote, double inner quotes, and defuse spreadsheet formula prefixes.
 */
export function bankFileCell(value: string): string {
  let text = value;
  if (/^[\t\r]/.test(text) || (!/^-?\d+(?:\.\d+)?$/.test(text) && /^\s*[=+@-]/.test(text))) {
    text = `'${text}`;
  }
  return `"${text.replaceAll('"', '""')}"`;
}

export function buildBankFile(input: BankFileInput): GeneratedFile {
  const rows: string[][] = [];
  if (!input.formatConfirmed) {
    rows.push([BANK_FILE_FORMAT_LABEL]);
  }
  rows.push([...BANK_FILE_HEADER]);
  for (const [index, line] of input.lines.entries()) {
    if (!LAST4.test(line.payeeBankLast4)) {
      throw new Error('bank file: payee account must be four characters');
    }
    rows.push([
      input.batchNumber,
      String(index + 1),
      line.payeeName,
      line.payeeBankLast4,
      line.amount,
      line.currency,
      line.paidOn,
      line.reference ?? '',
      line.payoutId,
    ]);
  }
  const text = `${rows.map((row) => row.map(bankFileCell).join(',')).join('\r\n')}\r\n`;
  return {
    filename: `${input.batchNumber.replaceAll('/', '-')}-bank-file-${input.exportCount}.csv`,
    declaredMime: 'text/csv',
    bytes: Buffer.from(text, 'utf8'),
  };
}
