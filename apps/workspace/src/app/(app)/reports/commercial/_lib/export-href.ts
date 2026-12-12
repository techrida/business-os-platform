/** The CSV download link for a dashboard section: the report key and the same filters the screen shows. */
export function exportHref(
  reportKey: string,
  filters: { from?: string; to?: string; owner?: string; source?: string; currency?: string },
  groupBy?: string,
): string {
  const params = new URLSearchParams();
  for (const name of ['from', 'to', 'owner', 'source', 'currency'] as const) {
    const value = filters[name];
    if (value !== undefined && value !== '') params.set(name, value);
  }
  if (groupBy !== undefined && groupBy !== '') params.set('groupBy', groupBy);
  const query = params.toString();
  return `/reports/export/${encodeURIComponent(reportKey)}${query === '' ? '' : `?${query}`}`;
}
