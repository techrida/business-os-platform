import type { ProjectProfitabilityRowDto } from '@bos/contracts';
import { moneyToString, parseDecimal, parseMoney } from '@bos/money-rules';

/** round2(margin / revenue x 100) as a string with 2 decimals; null when revenue is zero. */
export function marginPct(revenue: string, margin: string): string | null {
  const revenueAmount = parseDecimal(revenue);
  if (revenueAmount.isZero()) return null;

  return moneyToString(parseDecimal(margin).div(revenueAmount).times(100));
}

export function profitabilityRow(input: {
  projectId: string;
  projectName: string;
  revenue: string;
  cost: string;
}): Omit<ProjectProfitabilityRowDto, 'timesheetCost'> {
  const revenue = parseMoney(input.revenue);
  const cost = parseMoney(input.cost);
  const revenueNpr = moneyToString(revenue);
  const marginNpr = moneyToString(revenue.minus(cost));

  return {
    projectId: input.projectId,
    projectName: input.projectName,
    revenueNpr,
    directCostNpr: moneyToString(cost),
    marginNpr,
    marginPct: marginPct(revenueNpr, marginNpr),
  };
}
