// Unit tests of a T&M order's time budget (P7 C22): the one budget line it starts with, and budget/billed/left
// from its schedule lines. Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/time-billing/time-budget.test.ts
import { describe, expect, it } from 'vitest';

import { ScheduleRuleError } from '../rules';
import { planTimeBudget, timeBudgetOf } from './time-budget';

describe('planTimeBudget', () => {
  it('B1 plans one planned time line for the whole total', () => {
    expect(planTimeBudget('113000.00', '113000.00')).toEqual([
      {
        seq: 1,
        label: 'Unbilled time budget',
        trigger: 'time',
        percent: '100',
        amount: '113000.00',
        amountNpr: '113000.00',
        status: 'planned',
      },
    ]);
  });

  it('B2 refuses a zero total', () => {
    expect(() => planTimeBudget('0.00', '0.00')).toThrow(ScheduleRuleError);
  });
});

describe('timeBudgetOf', () => {
  it('B3 budget, billed and left from the lines', () => {
    expect(
      timeBudgetOf([
        { trigger: 'time', status: 'planned', amount: '70000.00' },
        { trigger: 'time', status: 'drafted', amount: '30000.00' },
        { trigger: 'time', status: 'cancelled', amount: '5000.00' },
        { trigger: 'manual', status: 'planned', amount: '1000.00' },
      ]),
    ).toEqual({ total: '100000.00', used: '30000.00', left: '70000.00' });
  });
});
