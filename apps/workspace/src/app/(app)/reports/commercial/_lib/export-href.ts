export function exportHref(
  reportKey: string,
  filters: { from?: string; to?: string; owner?: string; source?: string; currency?: string },
  groupBy?: string,
): string {
  const params = new URLSearchParams();
  for (const key of ['from', 'to', 'owner', 'source', 'currency'] as const)
    if (filters[key]) params.set(key, filters[key]);
  if (groupBy) params.set('groupBy', groupBy);
  const query = params.toString();
  return `/reports/export/${encodeURIComponent(reportKey)}${query ? `?${query}` : ''}`;
}
