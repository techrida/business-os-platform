// The hourly rate an approved T&M entry bills at (P7 C22, decision card B-05 option b): the person's agreed project
// rate, else the project's rate for anyone, else the person's rate card frozen on the entry, each only in the order's
// currency. Anything else cannot be billed, and says why. Pure; C23 drafts invoices with the same two functions.
import { type Currency } from '@bos/contracts';
import { Dec } from '@bos/locale';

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

export function resolveBillingRate(input: {
  orderCurrency: Currency;
  workDate: string;
  userId: string;
  projectRates: readonly ProjectRateInput[];
  frozenBillableRate: string | null;
  frozenRateCurrency: Currency | null;
}): ResolvedRate {
  // ISO dates compare as text; both ends are inclusive.
  const inForce = (r: ProjectRateInput) =>
    r.effectiveFrom <= input.workDate &&
    (r.effectiveTo === null || input.workDate <= r.effectiveTo);
  const inOrderCurrency = (r: ProjectRateInput, userId: string | null) =>
    inForce(r) && r.userId === userId && r.currency === input.orderCurrency;

  const own = input.projectRates.find((r) => inOrderCurrency(r, input.userId));
  if (own !== undefined) {
    return { rate: own.hourlyRate, source: 'project_rate', roleLabel: own.roleLabel };
  }
  const anyone = input.projectRates.find((r) => inOrderCurrency(r, null));
  if (anyone !== undefined) {
    return { rate: anyone.hourlyRate, source: 'project_rate', roleLabel: anyone.roleLabel };
  }
  const card =
    input.frozenBillableRate !== null && new Dec(input.frozenBillableRate).gt(0)
      ? input.frozenBillableRate
      : null;
  if (card !== null && input.frozenRateCurrency === input.orderCurrency) {
    return { rate: card, source: 'rate_card', roleLabel: null };
  }
  const projectRateInOtherCurrency = input.projectRates.some(
    (r) => inForce(r) && (r.userId === input.userId || r.userId === null),
  );
  if (projectRateInOtherCurrency || card !== null) return { cannotBill: 'other_currency' };
  return { cannotBill: 'no_rate' };
}

/** One entry's amount: round(hours * rate, 2), half up, as a 2-decimal string. */
export function lineAmount(hours: string, rate: string): string {
  return new Dec(hours).mul(rate).toFixed(2);
}
