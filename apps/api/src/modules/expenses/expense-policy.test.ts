import { bsMonthRange } from '@bos/locale';
import { describe, expect, it } from 'vitest';

import {
  evaluatePolicy,
  type PolicyCategory,
  type PolicyLimit,
  type PolicyLine,
  type PolicySubject,
  type PriorLine,
} from './expense-policy';
import { bsMonthKey } from './expenses.rules';

const TRAVEL = '00000000-0000-4000-8000-0000000000a1';
const MEALS = '00000000-0000-4000-8000-0000000000a2';
const FREE = '00000000-0000-4000-8000-0000000000a3';

const categories: ReadonlyMap<string, PolicyCategory> = new Map([
  [TRAVEL, { id: TRAVEL, receiptRequired: true, receiptExemptBelowNpr: null }],
  [MEALS, { id: MEALS, receiptRequired: true, receiptExemptBelowNpr: '500.00' }],
  [FREE, { id: FREE, receiptRequired: false, receiptExemptBelowNpr: null }],
]);

const anyone: PolicySubject = { roleKeys: [], departmentId: null };

function line(lineNo: number, over: Partial<PolicyLine> = {}): PolicyLine {
  return {
    key: `l${lineNo}`,
    lineNo,
    expenseDate: '2026-12-07',
    categoryId: TRAVEL,
    projectId: null,
    amountNpr: '100.00',
    hasReceipt: true,
    ...over,
  };
}

function limit(over: Partial<PolicyLimit>): PolicyLimit {
  return {
    id: 'lim',
    categoryId: null,
    roleKey: null,
    departmentId: null,
    projectId: null,
    basis: 'per_claim',
    limitNpr: '100.00',
    onBreach: 'block',
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    ...over,
  };
}

function prior(over: Partial<PriorLine>): PriorLine {
  return {
    expenseDate: '2026-12-07',
    categoryId: MEALS,
    projectId: null,
    amountNpr: '0.00',
    ...over,
  };
}

/** The BS year and month of `day`. */
function bsYearMonth(day: string): { year: number; month: number } {
  const [year = '', month = ''] = bsMonthKey(day).split('-');
  return { year: Number.parseInt(year, 10), month: Number.parseInt(month, 10) };
}

/** The AD start of the BS month after the one holding `day`. */
function nextBsMonthStart(day: string): string {
  const { year, month } = bsYearMonth(day);
  return month === 12 ? bsMonthRange(year + 1, 1).start : bsMonthRange(year, month + 1).start;
}

/** The AD start of the BS month holding `day`. */
function bsMonthStart(day: string): string {
  const { year, month } = bsYearMonth(day);
  return bsMonthRange(year, month).start;
}

describe('evaluatePolicy', () => {
  it('P1 no limits and receipts present: no flag', () => {
    const result = evaluatePolicy([line(1), line(2)], categories, [], anyone, []);
    expect(result.flags.get('l1')).toEqual([]);
    expect(result.flags.get('l2')).toEqual([]);
    expect(result.overPolicy).toBe(false);
    expect(result.receiptMissing).toEqual([]);
    expect(result.overLimitBlock).toEqual([]);
  });

  it('P2 a receipt is needed unless the category exempts the amount', () => {
    const result = evaluatePolicy(
      [
        line(1, { categoryId: MEALS, amountNpr: '499.99', hasReceipt: false }),
        line(2, { categoryId: MEALS, amountNpr: '500.00', hasReceipt: false }),
        line(3, { categoryId: TRAVEL, amountNpr: '10.00', hasReceipt: false }),
        line(4, { categoryId: FREE, amountNpr: '9000.00', hasReceipt: false }),
      ],
      categories,
      [],
      anyone,
      [],
    );
    expect(result.flags.get('l1')).toEqual([]);
    expect(result.flags.get('l2')).toEqual(['receipt_missing']);
    expect(result.flags.get('l3')).toEqual(['receipt_missing']);
    expect(result.flags.get('l4')).toEqual([]);
    expect(result.receiptMissing).toEqual([2, 3]);
    expect(result.overPolicy).toBe(false);
  });

  it('P3 per-claim limits: every matching limit applies; the lowest breaches first', () => {
    const limits = [
      limit({ id: 'esc', categoryId: TRAVEL, limitNpr: '1000.00', onBreach: 'escalate' }),
      limit({ id: 'blk', categoryId: TRAVEL, limitNpr: '5000.00', onBreach: 'block' }),
    ];
    const small = evaluatePolicy(
      [line(1, { amountNpr: '600.00' }), line(2, { amountNpr: '600.00' })],
      categories,
      limits,
      anyone,
      [],
    );
    expect(small.flags.get('l1')).toEqual(['over_limit_escalate']);
    expect(small.flags.get('l2')).toEqual(['over_limit_escalate']);
    expect(small.overLimitBlock).toEqual([]);
    expect(small.overPolicy).toBe(true);

    const big = evaluatePolicy(
      [line(1, { amountNpr: '3000.00' }), line(2, { amountNpr: '2500.00' })],
      categories,
      limits,
      anyone,
      [],
    );
    expect(big.flags.get('l1')).toEqual(['over_limit_block', 'over_limit_escalate']);
    expect(big.flags.get('l2')).toEqual(['over_limit_block', 'over_limit_escalate']);
    expect(big.overLimitBlock).toEqual([1, 2]);
    expect(big.overPolicy).toBe(true);
  });

  it('P4 role, department, project and dates narrow a limit', () => {
    const over = [line(1, { amountNpr: '150.00' })];
    const sales = [limit({ roleKey: 'sales' })];
    expect(
      evaluatePolicy(over, categories, sales, { roleKeys: ['finance'], departmentId: null }, [])
        .overLimitBlock,
    ).toEqual([]);
    expect(
      evaluatePolicy(over, categories, sales, { roleKeys: ['sales'], departmentId: null }, [])
        .overLimitBlock,
    ).toEqual([1]);
    expect(
      evaluatePolicy(over, categories, sales, { roleKeys: null, departmentId: null }, [])
        .overLimitBlock,
    ).toEqual([]);

    const department = [limit({ departmentId: '00000000-0000-4000-8000-0000000000d2' })];
    expect(
      evaluatePolicy(
        over,
        categories,
        department,
        { roleKeys: [], departmentId: '00000000-0000-4000-8000-0000000000d1' },
        [],
      ).overLimitBlock,
    ).toEqual([]);

    const projectLines = [
      line(1, { amountNpr: '150.00', projectId: '00000000-0000-4000-8000-0000000000e1' }),
      line(2, { amountNpr: '150.00', projectId: '00000000-0000-4000-8000-0000000000e2' }),
    ];
    const project = evaluatePolicy(
      projectLines,
      categories,
      [limit({ projectId: '00000000-0000-4000-8000-0000000000e2' })],
      anyone,
      [],
    );
    expect(project.flags.get('l1')).toEqual([]);
    expect(project.flags.get('l2')).toEqual(['over_limit_block']);
    expect(project.overLimitBlock).toEqual([2]);

    expect(
      evaluatePolicy(over, categories, [limit({ effectiveTo: '2026-12-06' })], anyone, [])
        .overLimitBlock,
    ).toEqual([]);
  });

  it("P5 per-day and per-month limits add the employee's other claims", () => {
    const perDay = [limit({ categoryId: MEALS, basis: 'per_day', limitNpr: '1000.00' })];
    const day = evaluatePolicy(
      [
        line(1, { categoryId: MEALS, expenseDate: '2026-12-07', amountNpr: '300.00' }),
        line(2, { categoryId: MEALS, expenseDate: '2026-12-08', amountNpr: '300.00' }),
      ],
      categories,
      perDay,
      anyone,
      [prior({ expenseDate: '2026-12-07', categoryId: MEALS, amountNpr: '800.00' })],
    );
    expect(day.flags.get('l1')).toEqual(['over_limit_block']);
    expect(day.flags.get('l2')).toEqual([]);
    expect(day.overLimitBlock).toEqual([1]);

    const thisMonth = bsMonthKey('2026-12-07');
    const nextStart = nextBsMonthStart('2026-12-07');
    expect(bsMonthKey(nextStart)).not.toBe(thisMonth);
    const monthStart = bsMonthStart('2026-12-07');
    expect(monthStart < '2026-12-07').toBe(true);

    const perMonth = [limit({ categoryId: null, basis: 'per_month', limitNpr: '1000.00' })];
    const month = evaluatePolicy(
      [
        line(1, { categoryId: MEALS, expenseDate: '2026-12-07', amountNpr: '200.00' }),
        line(2, { categoryId: MEALS, expenseDate: nextStart, amountNpr: '200.00' }),
      ],
      categories,
      perMonth,
      anyone,
      [prior({ expenseDate: monthStart, categoryId: TRAVEL, amountNpr: '900.00' })],
    );
    expect(month.flags.get('l1')).toEqual(['over_limit_block']);
    expect(month.flags.get('l2')).toEqual([]);

    // A project-specific limit counts only prior spend on its project.
    const projectA = '00000000-0000-4000-8000-0000000000e1';
    const projectB = '00000000-0000-4000-8000-0000000000e2';
    const projectDay = [
      limit({ categoryId: MEALS, projectId: projectA, basis: 'per_day', limitNpr: '1000.00' }),
    ];
    const projectLine = [line(1, { categoryId: MEALS, projectId: projectA, amountNpr: '300.00' })];
    expect(
      evaluatePolicy(projectLine, categories, projectDay, anyone, [
        prior({ projectId: projectB, amountNpr: '800.00' }),
      ]).overLimitBlock,
    ).toEqual([]);
    expect(
      evaluatePolicy(projectLine, categories, projectDay, anyone, [
        prior({ projectId: projectA, amountNpr: '800.00' }),
      ]).overLimitBlock,
    ).toEqual([1]);

    // A limit in force from mid-month ignores the prior spend before it starts.
    const midMonth = [
      limit({
        categoryId: null,
        basis: 'per_month',
        limitNpr: '1000.00',
        effectiveFrom: '2026-12-07',
      }),
    ];
    expect(
      evaluatePolicy(
        [line(1, { categoryId: MEALS, expenseDate: '2026-12-07', amountNpr: '200.00' })],
        categories,
        midMonth,
        anyone,
        [prior({ expenseDate: monthStart, amountNpr: '900.00' })],
      ).overLimitBlock,
    ).toEqual([]);
  });
});
