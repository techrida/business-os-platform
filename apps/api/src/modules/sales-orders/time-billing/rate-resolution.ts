// The hourly rate an approved T&M entry bills at (P7 C22, decision card B-05 option b): the person's agreed project
// rate, else the project's rate for anyone, else the person's rate card frozen on the entry, each only in the order's
// currency. Anything else cannot be billed, and says why. Pure; C23 drafts invoices with the same two functions.
import { type Currency } from '@bos/contracts';

export interface ProjectRateInput {
  userId: string | null;
  currency: Currency;
  hourlyRate: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  roleLabel: string | null;
}

export type ResolvedRate =
  | { rate: string; source: 'project_rate' | 'rate_card'; roleLabel: string | null }
  | { cannotBill: 'no_rate' | 'other_currency' };

export function resolveBillingRate(_input: {
  orderCurrency: Currency;
  workDate: string;
  userId: string;
  projectRates: readonly ProjectRateInput[];
  frozenBillableRate: string | null;
  frozenRateCurrency: Currency | null;
}): ResolvedRate {
  throw new Error('not implemented');
}

/** One entry's amount: round(hours * rate, 2), half up, as a 2-decimal string. */
export function lineAmount(_hours: string, _rate: string): string {
  throw new Error('not implemented');
}
