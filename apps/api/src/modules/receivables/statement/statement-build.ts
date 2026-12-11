// Statement of account sections (P7 C26). Pure: no I/O. Debits (invoice, debit note, payment reversal) add to what
// the customer owes; credits (credit note, payment) take from it. One section per currency, never netted (A6).
import type { Currency } from '@bos/contracts';
import { Dec } from '@bos/locale';

export type StatementLineKind =
  'invoice' | 'debit_note' | 'credit_note' | 'payment' | 'payment_reversed';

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
  const groups = new Map<Currency, StatementItem[]>();
  for (const item of items) {
    const group = groups.get(item.currency) ?? [];
    group.push(item);
    groups.set(item.currency, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, group]) => {
      let opening = new Dec(0);
      for (const item of group)
        if (item.documentDate < from)
          opening = opening.plus(
            item.direction === 'debit' ? item.amount : new Dec(item.amount).negated(),
          );
      let balance = opening;
      let totalDebit = new Dec(0);
      let totalCredit = new Dec(0);
      const lines: StatementLine[] = [];
      for (const item of group) {
        if (item.documentDate < from) continue;
        const debit = item.direction === 'debit';
        const amount = new Dec(item.amount);
        const kind: StatementLineKind =
          item.sourceType === 'tax_invoice'
            ? 'invoice'
            : item.sourceType === 'payment'
              ? debit
                ? 'payment_reversed'
                : 'payment'
              : item.sourceType;
        balance = debit ? balance.plus(amount) : balance.minus(amount);
        if (debit) totalDebit = totalDebit.plus(amount);
        else totalCredit = totalCredit.plus(amount);
        lines.push({
          date: item.documentDate,
          kind,
          number: item.number,
          dueDate: kind === 'invoice' || kind === 'debit_note' ? item.dueDate : null,
          debit: debit ? amount.toFixed(2) : null,
          credit: debit ? null : amount.toFixed(2),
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
    });
}
