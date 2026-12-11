// Statement of account sections (P7 C26). Pure: no I/O. Debits (invoice, debit note, payment reversal) add to what
// the customer owes; credits (credit note, payment) take from it. One section per currency, never netted (A6).
import type { Currency } from '@bos/contracts';

export type StatementLineKind =
  | 'invoice'
  | 'debit_note'
  | 'credit_note'
  | 'payment'
  | 'payment_reversed';

export interface StatementItem {
  currency: Currency;
  direction: 'debit' | 'credit';
  sourceType: 'tax_invoice' | 'debit_note' | 'credit_note' | 'payment';
  number: string | null;
  /** Positive, numeric(18,2) text. */
  amount: string;
  documentDate: string;
  dueDate: string | null;
}

export interface StatementLine {
  date: string;
  kind: StatementLineKind;
  number: string | null;
  dueDate: string | null;
  debit: string | null;
  credit: string | null;
  balance: string;
}

export interface StatementSection {
  currency: Currency;
  opening: string;
  lines: StatementLine[];
  totalDebit: string;
  totalCredit: string;
  closing: string;
}

export interface StatementData {
  companyName: string;
  customerName: string;
  from: string;
  to: string;
  generatedOn: string;
  sections: StatementSection[];
}

/** `items` are already limited to document dates on or before `to`, sorted by currency, date, then creation. */
export function buildStatementSections(
  items: readonly StatementItem[],
  from: string,
): StatementSection[] {
  void items;
  void from;
  throw new Error('not implemented');
}
