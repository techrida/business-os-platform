// A T&M order's budget (P7 C22): the one `time` schedule line it starts with, and what is billed and left of it.
// Pure: the order's own schedule lines in, strings out (money in Dec, never JS numbers).
import { type TimeBudget } from '@bos/contracts';

import { type PlannedScheduleLine } from '../rules';

/** The label of a T&M order's budget line (`parts/design-commercial.md:208`). */
export const TIME_BUDGET_LABEL = 'Unbilled time budget';

/** The one schedule line of a new T&M order: the whole total, trigger `time`, planned. */
export function planTimeBudget(_total: string, _totalNpr: string): PlannedScheduleLine[] {
  throw new Error('not implemented');
}

/** Budget, billed and left of a T&M order, from its schedule lines (`TimeBudgetSchema`). */
export function timeBudgetOf(
  _schedule: readonly { trigger: string; status: string; amount: string }[],
): TimeBudget {
  throw new Error('not implemented');
}
