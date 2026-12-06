import { APPROVAL_FACTS, type ApprovalFact, type Condition } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  changeLeafOp,
  conditionFits,
  conditionValueIssues,
  defaultLeaf,
  newLeaf,
  normalizeCondition,
  type ConditionLeaf,
} from './condition-form';

const QUOTE = APPROVAL_FACTS['quotation_version'] ?? [];
const BILL = APPROVAL_FACTS['vendor_bill'] ?? [];
const MEMO = APPROVAL_FACTS['test_memo'] ?? [];
const TAX = APPROVAL_FACTS['tax_invoice'] ?? [];
const TIMESHEET = APPROVAL_FACTS['timesheet_entry'] ?? [];

const currencySentence = 'the fact "currency" is not in the fact list of this document type';
const GUARD =
  'Margin (%) can be missing. Add "Margin is known" equals Yes before it in the same "all of these" group.';
const PATH = ['rules', 0, 'when'];

describe('conditionFits', () => {
  it.each<[string, Condition, readonly ApprovalFact[], string | null]>([
    ['amount as text', { field: 'amountNpr', op: 'gt', value: '100000.00' }, MEMO, null],
    ['amount as a number', { field: 'amountNpr', op: 'gte', value: 500 }, MEMO, null],
    [
      'an any group of amount and a yes-or-no fact',
      {
        any: [
          { field: 'amountNpr', op: 'gt', value: '1' },
          { field: 'discountApprovalRequired', op: 'eq', value: true },
        ],
      },
      QUOTE,
      null,
    ],
    ['a choice list', { field: 'band', op: 'in', value: ['management', 'founder'] }, BILL, null],
    ['one choice', { field: 'band', op: 'eq', value: 'founder' }, BILL, null],
    ['a yes-or-no fact with neq', { field: 'fromSchedule', op: 'neq', value: false }, TAX, null],
    [
      'a fact the list lacks',
      { field: 'currency', op: 'eq', value: 'USD' },
      MEMO,
      currencySentence,
    ],
    [
      'a yes-or-no fact compared with text',
      { field: 'fromSchedule', op: 'eq', value: 'false' },
      TAX,
      'the value of "fromSchedule" is not yes or no',
    ],
    [
      'a choice compared with a number',
      { field: 'kind', op: 'eq', value: 1 },
      TAX,
      'the value of "kind" is not one of its choices',
    ],
    [
      'a choice list with an unknown value',
      { field: 'band', op: 'in', value: ['gold'] },
      BILL,
      'the value of "band" is not one of its choices',
    ],
    [
      'a comparison the kind does not offer',
      { field: 'fromSchedule', op: 'gt', value: true },
      TAX,
      'the comparison "gt" cannot be used with the fact "fromSchedule"',
    ],
    [
      'a person fact',
      { field: 'projectManagerUserId', op: 'eq', value: 'x' },
      TIMESHEET,
      'the fact "projectManagerUserId" names a person, which a condition cannot test in the builder',
    ],
    [
      'a margin below zero',
      { field: 'marginPct', op: 'lt', value: '-5' },
      QUOTE,
      'the value of "marginPct" is below zero, which the builder cannot show',
    ],
    [
      'a number below zero',
      { field: 'hours', op: 'gt', value: -1 },
      TIMESHEET,
      'the value of "hours" is below zero, which the builder cannot show',
    ],
    [
      'a group with one leaf it cannot show',
      {
        all: [
          { field: 'amountNpr', op: 'gt', value: '1' },
          { field: 'currency', op: 'eq', value: 'USD' },
        ],
      },
      MEMO,
      currencySentence,
    ],
  ])(
    'conditionFits accepts what the builder can show and names what it cannot (%s)',
    (_, condition, facts, expected) => {
      expect(conditionFits(condition, facts)).toBe(expected);
    },
  );
});

describe('normalizeCondition', () => {
  it('normalizeCondition writes money as plain decimal text and leaves the rest', () => {
    const flag: Condition = { field: 'discountApprovalRequired', op: 'eq', value: true };
    expect(
      normalizeCondition(
        {
          all: [
            { field: 'amountNpr', op: 'gte', value: 500 },
            { field: 'amountNpr', op: 'gt', value: '100000.000' },
            { field: 'amountNpr', op: 'gt', value: '100000.00' },
            flag,
          ],
        },
        QUOTE,
      ),
    ).toEqual({
      all: [
        { field: 'amountNpr', op: 'gte', value: '500' },
        { field: 'amountNpr', op: 'gt', value: '100000' },
        { field: 'amountNpr', op: 'gt', value: '100000.00' },
        flag,
      ],
    });
    expect(
      normalizeCondition({ field: 'effectiveDiscountPct', op: 'gt', value: 12 }, QUOTE),
    ).toEqual({
      field: 'effectiveDiscountPct',
      op: 'gt',
      value: 12,
    });
  });
});

describe('changeLeafOp', () => {
  it.each<[ConditionLeaf, ConditionLeaf['op'], ConditionLeaf]>([
    [
      { field: 'band', op: 'eq', value: 'founder' },
      'in',
      { field: 'band', op: 'in', value: ['founder'] },
    ],
    [{ field: 'band', op: 'eq', value: '' }, 'in', { field: 'band', op: 'in', value: [] }],
    [
      { field: 'band', op: 'in', value: ['none', 'founder'] },
      'eq',
      { field: 'band', op: 'eq', value: 'none' },
    ],
    [{ field: 'band', op: 'in', value: [] }, 'neq', { field: 'band', op: 'neq', value: '' }],
    [
      { field: 'amountNpr', op: 'gt', value: '5' },
      'lte',
      { field: 'amountNpr', op: 'lte', value: '5' },
    ],
  ])(
    'changeLeafOp moves the value between one value and a list (%j to %s)',
    (leaf, op, expected) => {
      expect(changeLeafOp(leaf, op)).toEqual(expected);
    },
  );
});

describe('newLeaf and defaultLeaf', () => {
  it('new conditions start from the first fact a condition can test', () => {
    expect(newLeaf(MEMO)).toEqual({ field: 'amountNpr', op: 'gt', value: '' });
    expect(newLeaf(TIMESHEET)).toEqual({ field: 'hours', op: 'gt', value: '' });
    expect(newLeaf([])).toBeNull();
    expect(newLeaf([{ key: 'pm', label: 'PM', kind: 'user' }])).toBeNull();
    for (const kind of ['money', 'number', 'percent'] as const) {
      expect(defaultLeaf({ key: 'x', label: 'X', kind })).toEqual({
        field: 'x',
        op: 'gt',
        value: '',
      });
    }
    expect(defaultLeaf({ key: 'x', label: 'X', kind: 'boolean' })).toEqual({
      field: 'x',
      op: 'eq',
      value: true,
    });
    expect(defaultLeaf({ key: 'x', label: 'X', kind: 'text' })).toEqual({
      field: 'x',
      op: 'eq',
      value: '',
    });
    expect(
      defaultLeaf({ key: 'x', label: 'X', kind: 'choice', options: [{ value: 'a', label: 'A' }] }),
    ).toEqual({ field: 'x', op: 'eq', value: 'a' });
    expect(() => defaultLeaf({ key: 'x', label: 'X', kind: 'user' })).toThrow();
  });
});

describe('conditionValueIssues', () => {
  it.each<
    [string, Condition, readonly ApprovalFact[], { path: (string | number)[]; message: string }[]]
  >([
    [
      'a money value with three decimals',
      { field: 'discountAmountNpr', op: 'gt', value: '1.005' },
      QUOTE,
      [{ path: [...PATH, 'value'], message: 'Enter an amount with up to two decimal places.' }],
    ],
    [
      'an empty percent',
      { field: 'effectiveDiscountPct', op: 'gt', value: '' },
      QUOTE,
      [{ path: [...PATH, 'value'], message: 'Enter a number.' }],
    ],
    [
      'an empty choice list',
      { field: 'band', op: 'in', value: [] },
      BILL,
      [{ path: [...PATH, 'value'], message: 'Choose at least one value.' }],
    ],
    [
      'an empty choice inside an any group',
      {
        any: [
          { field: 'amountNpr', op: 'gt', value: '1' },
          { field: 'band', op: 'eq', value: '' },
        ],
      },
      BILL,
      [{ path: [...PATH, 'any', 1, 'value'], message: 'Choose a value.' }],
    ],
    ['a valid amount', { field: 'amountNpr', op: 'gt', value: '100' }, MEMO, []],
  ])(
    'the checks before saving name each empty or wrong value (%s)',
    (_, condition, facts, expected) => {
      expect(conditionValueIssues(condition, facts, PATH)).toEqual(expected);
    },
  );
});

describe('the margin guard', () => {
  const known: Condition = { field: 'marginKnown', op: 'eq', value: true };
  const margin: Condition = { field: 'marginPct', op: 'lt', value: '15' };
  it.each<[string, Condition, (string | number)[][]]>([
    ['after "Margin is known" in an all group', { all: [known, margin] }, []],
    ['alone', margin, [[...PATH, 'field']]],
    ['before "Margin is known"', { all: [margin, known] }, [[...PATH, 'all', 0, 'field']]],
    ['in an any group', { any: [known, margin] }, [[...PATH, 'any', 1, 'field']]],
    ['in an any group after "Margin is known"', { all: [known, { any: [margin, known] }] }, []],
    ['in a nested all group after "Margin is known"', { all: [known, { all: [margin] }] }, []],
    [
      'in a nested all group under an any group',
      { any: [known, { all: [margin] }] },
      [[...PATH, 'any', 1, 'all', 0, 'field']],
    ],
  ])(
    'a test of the margin must follow "Margin is known" in an all group (%s)',
    (_, condition, paths) => {
      expect(conditionValueIssues(condition, QUOTE, PATH)).toEqual(
        paths.map((path) => ({ path, message: GUARD })),
      );
    },
  );
});
