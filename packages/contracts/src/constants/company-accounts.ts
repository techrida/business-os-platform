// Moved from `company-accounts.ts` so client files can read them without the zod schemas; that file re-exports them.
import type { CompanyBankAccount, ExpenseAccount } from '../company-accounts.js';

/** The label shown for an id that matches no row of the entity (an arbitrary GUID saved before these lists existed). */
export const UNKNOWN_ACCOUNT_LABEL = 'Unknown account';

/** The picker label: "Nabil Bank ····1234 · NPR". `name` leads when it adds something to the bank name. */
export function companyBankAccountLabel(
  a: Pick<CompanyBankAccount, 'name' | 'bankName' | 'last4' | 'currency'>,
): string {
  return `${a.name} · ${a.bankName} ····${a.last4} · ${a.currency}`;
}

export const expenseAccountLabel = (a: Pick<ExpenseAccount, 'code' | 'name'>): string =>
  `${a.code} · ${a.name}`;
