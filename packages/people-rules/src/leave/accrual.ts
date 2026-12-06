// Leave accrual maths (P7 unit H11). Days are whole hundredths ('1.50' is 150): the package has no decimal
// library. Every date is an AD string YYYY-MM-DD. No clock.

/** '12.5' -> 1250; '-0.25' -> -25; '3' -> 300. Throws RangeError on any other text. */
export function toHundredths(days: string): number {
  throw new Error('not implemented');
}

/** 1250 -> '12.50'; -25 -> '-0.25'; 0 -> '0.00'. */
export function fromHundredths(value: number): string {
  throw new Error('not implemented');
}

/** Inclusive count of AD days from `from` to `to`; 0 when to < from. */
export function dayCount(from: string, to: string): number {
  throw new Error('not implemented');
}

/** AD day plus n days (n may be negative). */
export function addDays(day: string, n: number): string {
  throw new Error('not implemented');
}

export interface AccrualEmployee {
  /** null: treated as joined before every period. */
  joinDate: string | null;
  exitDate: string | null;
  gender: string | null;
  employmentType: string | null;
}

export interface AccrualEligibility {
  genders?: readonly string[];
  employmentTypes?: readonly string[];
  minServiceDays?: number;
}

/** Days of [start, end] the person was employed (join and exit days count). */
export function employedDays(employee: AccrualEmployee, start: string, end: string): number {
  throw new Error('not implemented');
}

/** True when the person meets every key of the rule on `onDay`. */
export function isEligible(
  rule: AccrualEligibility,
  employee: AccrualEmployee,
  onDay: string,
): boolean {
  throw new Error('not implemented');
}

/** Days earned for one period, in hundredths: perPeriod x employed / periodDays, rounded half up. */
export function prorate(perPeriodHundredths: number, employed: number, periodDays: number): number {
  throw new Error('not implemented');
}

/** The credit after the balance cap: min(credit, max(0, cap - balance)); no cap gives credit. */
export function capCredit(
  creditHundredths: number,
  balanceHundredths: number,
  capHundredths: number | null,
): number {
  throw new Error('not implemented');
}

/** At year close: how much moves to the next year and how much expires. Both >= 0; carry + expire = max(0, balance). */
export function carryForward(
  balanceHundredths: number,
  capHundredths: number | null,
): { carry: number; expire: number } {
  throw new Error('not implemented');
}

/**
 * The first AD day on which carried days expire: the first day of the BS month `months` after the BS month of
 * `nextYearStart`. Null when months is null. The caller passes the BS calendar helpers (no @bos/locale here).
 */
export function carryExpiryDay(
  nextYearStart: string,
  months: number | null,
  monthStart: (bsYear: number, bsMonth: number) => string,
  monthOf: (day: string) => { bsYear: number; bsMonth: number },
): string | null {
  throw new Error('not implemented');
}

/** Carried days still unused (carried days are used first): max(0, min(carried - used, balance)). */
export function carriedDaysToExpire(
  carriedHundredths: number,
  usedHundredths: number,
  balanceHundredths: number,
): number {
  throw new Error('not implemented');
}
