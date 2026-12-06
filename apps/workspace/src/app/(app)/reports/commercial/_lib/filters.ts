export interface DashboardParams {
  filters: { from?: string; to?: string; owner?: string; source?: string; currency?: string };
  pipelineBy: 'stage' | 'owner';
  quotationsBy: 'status' | 'value';
}

/** The dashboard's filters and groupings from the address; anything malformed is dropped. */
export function parseDashboardParams(
  _raw: Record<string, string | string[] | undefined>,
): DashboardParams {
  throw new Error('not implemented');
}
