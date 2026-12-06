// Pure rules of the retention run (P7 unit H05).

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** runDate minus `months` calendar months, AD, YYYY-MM-DD. The day is clamped to the last day of the target month. */
export function retentionCutOff(runDate: string, months: number): string {
  const [y, m, d] = runDate.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) - months;
  const ty = Math.floor(total / 12);
  const tm = total - ty * 12 + 1;
  const last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  return `${String(ty).padStart(4, '0')}-${pad2(tm)}-${pad2(Math.min(d, last))}`;
}
