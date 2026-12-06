const DAY_MS = 86_400_000;

/** Year, month and day of a `YYYY-MM-DD` date. */
function parts(isoDate: string): [number, number, number] {
  const [y = 0, m = 1, d = 1] = isoDate.split('-').map(Number);
  return [y, m, d];
}

/** Whole days from `from` to `to` (both `YYYY-MM-DD`); positive when `to` is later. */
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = parts(from);
  const [ty, tm, td] = parts(to);
  return (Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS;
}

/** `isoDate` (`YYYY-MM-DD`) moved by `days`, as `YYYY-MM-DD`. */
export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = parts(isoDate);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
