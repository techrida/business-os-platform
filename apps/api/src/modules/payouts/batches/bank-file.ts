import type { Currency } from '@bos/contracts';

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

export function bankFileCell(value: string): string {
  void value;
  throw new Error('not built');
}

export function buildBankFile(input: BankFileInput): GeneratedFile {
  void input;
  throw new Error('not built');
}
