// Leave accrual maths (P7 unit H11). Days are whole hundredths ('1.50' is 150): the package has no decimal
// library. Every date is an AD string YYYY-MM-DD. No clock.

/** '12.5' -> 1250; '-0.25' -> -25; '3' -> 300. Throws RangeError on any other text. */
export function toHundredths(days: string): number {
  const match = /^(-)?(\d{1,8})(?:\.(\d{1,2}))?$/.exec(days);
  if (match === null) throw new RangeError(`not a day amount: ${days}`);
  const [, sign, whole, frac] = match;
  const value = Number(whole) * 100 + Number((frac ?? '').padEnd(2, '0'));
  return sign === undefined ? value : -value;
}

/** 1250 -> '12.50'; -25 -> '-0.25'; 0 -> '0.00'. */
export function fromHundredths(value: number): string {
  const sign = value < 0 ? '-' : '';
  const a = Math.abs(value);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

const DAY_MS = 86_400_000;

/** Milliseconds of an AD day at UTC midnight, from the string's parts (never local time). */
function utc(day: string): number {
  const [year, month, date] = day.split('-').map(Number);
  return Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1);
}

/** Inclusive count of AD days from `from` to `to`; 0 when to < from. */
export function dayCount(from: string, to: string): number {
  return Math.max(0, (utc(to) - utc(from)) / DAY_MS + 1);
}

/** AD day plus n days (n may be negative). */
export function addDays(day: string, n: number): string {
  return new Date(utc(day) + n * DAY_MS).toISOString().slice(0, 10);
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
  const from = employee.joinDate !== null && employee.joinDate > start ? employee.joinDate : start;
  const to = employee.exitDate !== null && employee.exitDate < end ? employee.exitDate : end;
  return dayCount(from, to);
}

/** True when the person meets every key of the rule on `onDay`. */
export function isEligible(
  rule: AccrualEligibility,
  employee: AccrualEmployee,
  onDay: string,
): boolean {
  if (
    rule.genders !== undefined &&
    (employee.gender === null || !rule.genders.includes(employee.gender))
  ) {
    return false;
  }
  if (
    rule.employmentTypes !== undefined &&
    (employee.employmentType === null || !rule.employmentTypes.includes(employee.employmentType))
  ) {
    return false;
  }
  if (rule.minServiceDays !== undefined && rule.minServiceDays > 0) {
    if (employee.joinDate === null) return false;
    if (dayCount(employee.joinDate, onDay) < rule.minServiceDays) return false;
  }
  return true;
}

/** Days earned for one period, in hundredths: perPeriod x employed / periodDays, rounded half up. */
export function prorate(perPeriodHundredths: number, employed: number, periodDays: number): number {
  if (employed >= periodDays) return perPeriodHundredths;
  if (employed <= 0) return 0;
  return Math.floor((perPeriodHundredths * employed * 2 + periodDays) / (2 * periodDays));
}

/** The credit after the balance cap: min(credit, max(0, cap - balance)); no cap gives credit. */
export function capCredit(
  creditHundredths: number,
  balanceHundredths: number,
  capHundredths: number | null,
): number {
  if (capHundredths === null) return creditHundredths;
  return Math.min(creditHundredths, Math.max(0, capHundredths - balanceHundredths));
}

/** At year close: how much moves to the next year and how much expires. Both >= 0; carry + expire = max(0, balance). */
export function carryForward(
  balanceHundredths: number,
  capHundredths: number | null,
): { carry: number; expire: number } {
  if (balanceHundredths <= 0) return { carry: 0, expire: 0 };
  const carry =
    capHundredths === null ? balanceHundredths : Math.min(balanceHundredths, capHundredths);
  return { carry, expire: balanceHundredths - carry };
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
  if (months === null) return null;
  const { bsYear, bsMonth } = monthOf(nextYearStart);
  const m = bsMonth - 1 + months;
  return monthStart(bsYear + Math.floor(m / 12), (m % 12) + 1);
}

/** Carried days still unused (carried days are used first): max(0, min(carried - used, balance)). */
export function carriedDaysToExpire(
  carriedHundredths: number,
  usedHundredths: number,
  balanceHundredths: number,
): number {
  return Math.max(0, Math.min(carriedHundredths - usedHundredths, balanceHundredths));
}
