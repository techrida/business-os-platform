// A T&M order's budget (P7 C22): the one `time` schedule line it starts with, and what is billed and left of it.
// Pure: the order's own schedule lines in, strings out (money in Dec, never JS numbers).
import { type TimeBudget } from '@bos/contracts';
import { Dec } from '@bos/locale';

import { type PlannedScheduleLine, ScheduleRuleError } from '../rules';

/** The label of a T&M order's budget line (`parts/design-commercial.md:208`). */
export const TIME_BUDGET_LABEL = 'Unbilled time budget';

/** The `time` line statuses that count as billed. */
const BILLED = new Set(['billable', 'drafted', 'invoiced']);

/** The one schedule line of a new T&M order: the whole total, trigger `time`, planned. */
export function planTimeBudget(total: string, totalNpr: string): PlannedScheduleLine[] {
  if (new Dec(total).lte(0) || new Dec(totalNpr).lte(0)) {
    throw new ScheduleRuleError('A time and materials order needs a total above zero');
  }
  return [
    {
      seq: 1,
      label: TIME_BUDGET_LABEL,
      trigger: 'time',
      percent: '100',
      amount: new Dec(total).toFixed(2),
      amountNpr: new Dec(totalNpr).toFixed(2),
      status: 'planned',
    },
  ];
}

/** Budget, billed and left of a T&M order, from its schedule lines (`TimeBudgetSchema`). */
export function timeBudgetOf(
  schedule: readonly { trigger: string; status: string; amount: string }[],
): TimeBudget {
  let left = new Dec(0);
  let used = new Dec(0);
  for (const line of schedule) {
    if (line.trigger !== 'time') continue;
    if (line.status === 'planned') left = left.plus(line.amount);
    else if (BILLED.has(line.status)) used = used.plus(line.amount);
  }
  return { total: left.plus(used).toFixed(2), used: used.toFixed(2), left: left.toFixed(2) };
}
