// The leave year holding a day on a basis (P7 unit H11): the same rule as the API's `bounds` (leave-years.service.ts),
// used to prefill "Open leave year". Pure: no I/O.
import type { LeaveYearBasis } from '@bos/contracts';
import { bsMonthOfDay, bsMonthRange, bsYearRange, fiscalYearOf } from '@bos/locale';

export function yearBounds(
  basis: LeaveYearBasis,
  day: string,
): { label: string; start: string; end: string } {
  if (basis === 'fiscal_year') {
    // fiscalYearOf takes an instant: Kathmandu midnight of the day.
    const label = fiscalYearOf(new Date(`${day}T00:00:00+05:45`));
    return { label, ...bsYearRange(label) };
  }
  const { bsYear } = bsMonthOfDay(day);
  return {
    label: String(bsYear),
    start: bsMonthRange(bsYear, 1).start,
    end: bsMonthRange(bsYear, 12).end,
  };
}
