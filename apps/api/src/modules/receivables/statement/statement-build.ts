// Statement of account sections (P7 C26). Pure: no I/O. Debits (invoice, debit note, payment reversal) add to what
// the customer owes; credits (credit note, payment) take from it. One section per currency, never netted (A6).
import type { Currency } from '@bos/contracts';
import { Dec } from '@bos/locale';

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
  const byCurrency = new Map<Currency, StatementItem[]>();
  for (const entry of items) {
    const group = byCurrency.get(entry.currency);
    if (group === undefined) byCurrency.set(entry.currency, [entry]);
    else group.push(entry);
  }
  return [...byCurrency.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((currency) => sectionOf(currency, byCurrency.get(currency) ?? [], from));
}

/** One currency's opening balance, its lines with a running balance, and its closing balance. */
function sectionOf(currency: Currency, items: readonly StatementItem[], from: string): StatementSection {
  let balance = new Dec(0);
  for (const entry of items) {
    if (entry.documentDate < from) balance = signed(balance, entry);
  }
  const opening = balance;
  let totalDebit = new Dec(0);
  let totalCredit = new Dec(0);
  const lines: StatementLine[] = [];
  for (const entry of items) {
    if (entry.documentDate < from) continue;
    const kind = kindOf(entry);
    const amount = new Dec(entry.amount);
    let debit: string | null = null;
    let credit: string | null = null;
    if (entry.direction === 'debit') {
      balance = balance.plus(amount);
      totalDebit = totalDebit.plus(amount);
      debit = amount.toFixed(2);
    } else {
      balance = balance.minus(amount);
      totalCredit = totalCredit.plus(amount);
      credit = amount.toFixed(2);
    }
    lines.push({
      date: entry.documentDate,
      kind,
      number: entry.number,
      dueDate: kind === 'invoice' || kind === 'debit_note' ? entry.dueDate : null,
      debit,
      credit,
      balance: balance.toFixed(2),
    });
  }
  return {
    currency,
    opening: opening.toFixed(2),
    lines,
    totalDebit: totalDebit.toFixed(2),
    totalCredit: totalCredit.toFixed(2),
    closing: balance.toFixed(2),
  };
}

/** A debit adds to what the customer owes; a credit takes from it. */
function signed(balance: Dec, entry: StatementItem): Dec {
  const amount = new Dec(entry.amount);
  return entry.direction === 'debit' ? balance.plus(amount) : balance.minus(amount);
}

function kindOf(entry: StatementItem): StatementLineKind {
  switch (entry.sourceType) {
    case 'tax_invoice':
      return 'invoice';
    case 'debit_note':
      return 'debit_note';
    case 'credit_note':
      return 'credit_note';
    default:
      return entry.direction === 'credit' ? 'payment' : 'payment_reversed';
  }
}
