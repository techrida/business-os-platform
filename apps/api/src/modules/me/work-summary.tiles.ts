// The "My tasks" and "Timesheets" tiles of the work summary (P7 unit H10). Both belong to the login, so they show
// whether or not the caller has an employee record.

/** The Sunday that starts the week of `day` (AD, YYYY-MM-DD). Nepal's working week starts on Sunday. */
export function weekStartOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}

/** "12.50" -> "12.5", "8.00" -> "8", "0" -> "0". */
export function trimHours(value: string): string {
  if (!value.includes('.')) return value;
  return value.replace(/0+$/, '').replace(/\.$/, '');
}
