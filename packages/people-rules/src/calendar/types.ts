// Inputs and outputs of the working-day count (P7 unit H09). Every date is an AD string YYYY-MM-DD.
export interface WeekendRule {
  effectiveFrom: string;
  effectiveTo: string | null;
  weekendDays: number[];
  halfDays: number[];
}
export interface HolidayInput {
  date: string;
  name: string;
  audience: 'all' | 'female' | 'male';
  halfDay: boolean;
}
export type DayPart = 'full' | 'first_half' | 'second_half';
export interface SkippedDay {
  date: string;
  kind: 'weekend' | 'holiday' | 'half_day';
  name: string | null;
}
