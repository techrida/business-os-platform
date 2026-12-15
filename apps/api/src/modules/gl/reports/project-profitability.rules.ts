import type { ProjectProfitabilityRowDto } from '@bos/contracts';

/** round2(margin / revenue x 100) as a string with 2 decimals; null when revenue is zero. */
export function marginPct(_revenue: string, _margin: string): string | null {
  throw new Error('Project profitability rules are not implemented yet');
}

export function profitabilityRow(_input: {
  projectId: string;
  projectName: string;
  revenue: string;
  cost: string;
}): Omit<ProjectProfitabilityRowDto, 'timesheetCost'> {
  throw new Error('Project profitability rules are not implemented yet');
}
