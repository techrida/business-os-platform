export const SERIALS_PATH = '/inventory/serials';
export const NO_STOCK_ACCESS = 'Your roles do not include stock.';
export const WARRANTY_WINDOWS = [30, 60, 90] as const;

/** today (Kathmandu) plus `days`, as YYYY-MM-DD. */
export function daysFromToday(days: number, now: Date = new Date()): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(now);
  const day = new Date(`${today}T00:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** '4.0000' gives '4'; '2.5000' gives '2.5'; '0.0000' gives '0'. */
export function quantityText(value: string): string {
  if (!value.includes('.')) return value;
  const trimmed = value.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}
