import type { JournalType } from '@bos/contracts';

export const JOURNAL_SOURCE_HREFS: Readonly<Record<string, (sourceId: string) => string>> = {
  tax_invoice: (id) => `/invoices/${id}`,
  debit_note: (id) => `/invoices/${id}`,
  credit_note: (id) => `/invoices/${id}`,
  payment: (id) => `/payments/${id}`,
  vendor_bill: (id) => `/payables/bills/${id}`,
  vendor_debit_note: (id) => `/payables/bills/${id}`,
  vendor_credit_note: (id) => `/payables/bills/${id}`,
  vendor_payment: (id) => `/payables/payouts/${id}`,
  tax_payout: (id) => `/payables/payouts/${id}`,
  fiscal_year_close: () => '/accounting/periods',
};

export function journalSourceHref(sourceType: string, sourceId: string): string | null {
  return JOURNAL_SOURCE_HREFS[sourceType]?.(sourceId) ?? null;
}

export function canSeeEmployee(
  journalType: JournalType,
  grants: { payrollRunRead: boolean; expenseRead: boolean },
): boolean {
  return journalType === 'payroll' ? grants.payrollRunRead : grants.expenseRead;
}

export const ledgerLineOrder = (line: { accountingDate: string; lineNo: number }) => [
  line.accountingDate,
  line.lineNo,
];
