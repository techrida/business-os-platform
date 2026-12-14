import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';

export const TEAM_LEAVE_FIRST_BS_YEAR = 2000;
export const TEAM_LEAVE_LAST_BS_YEAR = 2090;

/** 'YYYY-MM' to numbers; null when the shape is wrong or the year is outside 2000..2090. */
export function parseBsMonthKey(
  key: string | undefined,
): { bsYear: number; bsMonth: number } | null {
  if (key === undefined || !/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) return null;
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  if (year < TEAM_LEAVE_FIRST_BS_YEAR || year > TEAM_LEAVE_LAST_BS_YEAR) return null;
  return { bsYear: year, bsMonth: month };
}

/** Numbers to 'YYYY-MM' (month with two digits). */
export function bsMonthKeyOf(bsYear: number, bsMonth: number): string {
  return `${bsYear}-${String(bsMonth).padStart(2, '0')}`;
}

/** The month `delta` months away; null when it leaves 2000-01..2090-12. */
export function shiftBsMonthKey(key: string, delta: -1 | 1): string | null {
  const parsed = parseBsMonthKey(key);
  if (parsed === null) return null;
  let { bsYear, bsMonth } = parsed;
  bsMonth += delta;
  if (bsMonth === 0) {
    bsYear -= 1;
    bsMonth = 12;
  } else if (bsMonth === 13) {
    bsYear += 1;
    bsMonth = 1;
  }
  if (bsYear < TEAM_LEAVE_FIRST_BS_YEAR || bsYear > TEAM_LEAVE_LAST_BS_YEAR) return null;
  return bsMonthKeyOf(bsYear, bsMonth);
}

/** The BS month that holds today in Kathmandu. */
export function currentBsMonthKey(now: Date): string {
  const { bsYear, bsMonth } = bsMonthOfDay(kathmanduDateString(now));
  return bsMonthKeyOf(bsYear, bsMonth);
}
