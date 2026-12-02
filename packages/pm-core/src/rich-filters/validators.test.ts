// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';

import type { TFilterExpression, TFilterValue } from '../types/rich-filters.js';
import type { SingleOrArray } from '../types/utils.js';
import { buildFilterExpression } from './builder.js';
import { createAndGroupNode, createConditionNode } from './nodes.js';
import {
  FilterValidationError,
  WORK_ITEM_FILTER_SCHEMA,
  assertConditionValueShape,
  assertValidFilterExpression,
  hasValidValue,
  parseExactDecimal,
  parseRangeBound,
  shouldNotifyChangeForExpression,
  validateConditionValue,
  validateFilterCondition,
  validateFilterExpression,
} from './validators.js';
import type { TFilterValidationIssueCode } from './validators.js';

// Deliberately malformed input that the types would otherwise reject.
const loose = (value: unknown): SingleOrArray<TFilterValue> => value as SingleOrArray<TFilterValue>;

let counter = 0;
const generateId = (): string => `n${(counter += 1)}`;

const codes = (
  expression: unknown,
  schema = WORK_ITEM_FILTER_SCHEMA,
): TFilterValidationIssueCode[] => {
  const result = validateFilterExpression(expression, { schema });
  return result.valid ? [] : result.issues.map((issue) => issue.code);
};

const condition = (property: string, operator: string, value: unknown): unknown => ({
  id: `c-${property}-${operator}-${JSON.stringify(value)}`,
  type: 'condition',
  property,
  operator,
  value,
});

describe('Plane value helpers', () => {
  it('hasValidValue', () => {
    expect(hasValidValue(null)).toBe(false);
    expect(hasValidValue(undefined)).toBe(false);
    expect(hasValidValue([])).toBe(false);
    expect(hasValidValue(loose([null, undefined]))).toBe(false);
    expect(hasValidValue(['a'])).toBe(true);
    expect(hasValidValue(0)).toBe(true);
    expect(hasValidValue(false)).toBe(true);
  });

  it('shouldNotifyChangeForExpression', () => {
    const empty = createConditionNode(
      { property: 'state_id', operator: 'in', value: [] },
      { generateId },
    );
    const set = createConditionNode(
      { property: 'state_id', operator: 'in', value: ['s'] },
      { generateId },
    );
    expect(shouldNotifyChangeForExpression(null)).toBe(false);
    expect(shouldNotifyChangeForExpression(empty)).toBe(false);
    expect(shouldNotifyChangeForExpression(createAndGroupNode([empty, set], { generateId }))).toBe(
      true,
    );
  });
});

describe('expression shape', () => {
  it('accepts a valid nested work-item filter', () => {
    const expression = {
      id: 'root',
      type: 'group',
      logicalOperator: 'and',
      children: [
        condition('state_group', 'in', ['backlog', 'started']),
        condition('priority', 'exact', 'urgent'),
        {
          id: 'inner',
          type: 'group',
          logicalOperator: 'and',
          children: [condition('target_date', 'range', ['2024-01-01', '2024-12-31'])],
        },
      ],
    };
    expect(codes(expression)).toEqual([]);
    expect(assertValidFilterExpression(expression, { schema: WORK_ITEM_FILTER_SCHEMA })).toBe(
      expression,
    );
  });

  it('rejects malformed nodes', () => {
    expect(codes(null)).toEqual(['invalid-node']);
    expect(codes([])).toEqual(['invalid-node']);
    expect(codes({ id: 'x', type: 'other' })).toEqual(['invalid-node']);
    expect(
      codes({
        id: '',
        type: 'group',
        logicalOperator: 'and',
        children: [condition('priority', 'exact', 'low')],
      }),
    ).toEqual(['invalid-id']);
    expect(codes({ id: 'g', type: 'group', logicalOperator: 'or', children: [] })).toEqual([
      'invalid-logical-operator',
    ]);
    expect(codes({ id: 'g', type: 'group', logicalOperator: 'and', children: [] })).toEqual([
      'empty-group',
    ]);
    const dup = condition('priority', 'exact', 'low');
    expect(codes({ id: 'g', type: 'group', logicalOperator: 'and', children: [dup, dup] })).toEqual(
      ['duplicate-id'],
    );
  });

  it('limits nesting depth', () => {
    let node: unknown = condition('priority', 'exact', 'low');
    for (let i = 0; i < 40; i += 1) {
      node = { id: `g${i}`, type: 'group', logicalOperator: 'and', children: [node] };
    }
    expect(codes(node)).toEqual(['too-deep']);
  });

  it('throws FilterValidationError from the assert form', () => {
    expect(() => assertValidFilterExpression({})).toThrow(FilterValidationError);
  });
});

describe('property keys and operators', () => {
  it('rejects unknown and empty properties', () => {
    expect(codes(condition('nope', 'exact', 'x'))).toEqual(['unknown-property']);
    expect(codes(condition('', 'exact', 'x'))).toEqual(['invalid-property']);
    expect(codes(condition('__proto__', 'exact', 'x'))).toEqual(['unknown-property']);
    expect(codes(condition('toString', 'exact', 'x'))).toEqual(['unknown-property']);
  });

  it('accepts any property without a schema', () => {
    expect(validateFilterExpression(condition('custom_field', 'exact', 'x')).valid).toBe(true);
  });

  it('rejects unsupported and disallowed operators', () => {
    expect(codes(condition('priority', 'contains', 'x'))).toEqual(['unsupported-operator']);
    expect(codes(condition('priority', 'range', ['a', 'b']))).toEqual(['operator-not-allowed']);
    expect(codes(condition('start_date', 'in', ['2024-01-01']))).toEqual(['operator-not-allowed']);
  });
});

describe('value shapes', () => {
  it('requires a scalar for exact and an array for in', () => {
    expect(codes(condition('priority', 'exact', ['low']))).toEqual(['invalid-value']);
    expect(codes(condition('state_id', 'in', 's1'))).toEqual(['invalid-value']);
    expect(codes(condition('state_id', 'in', []))).toEqual(['empty-value']);
    expect(codes(condition('state_id', 'in', ['a', 'a']))).toEqual(['duplicate-value']);
  });

  it('rejects empty, null and wrong-kind items', () => {
    expect(codes(condition('state_id', 'exact', ''))).toEqual(['empty-value']);
    expect(codes(condition('state_id', 'exact', '   '))).toEqual(['empty-value']);
    expect(codes(condition('state_id', 'exact', null))).toEqual(['empty-value']);
    expect(codes(condition('state_id', 'in', ['a', null]))).toEqual(['empty-value']);
    expect(codes(condition('state_id', 'exact', 5))).toEqual(['invalid-value']);
    expect(codes(condition('priority', 'exact', 'critical'))).toEqual(['value-not-allowed']);
    expect(codes(condition('start_date', 'exact', '2024-02-30'))).toEqual(['invalid-value']);
    expect(codes(condition('start_date', 'exact', new Date(0)))).toEqual(['invalid-value']);
  });

  it('validates generic values without a schema', () => {
    expect(validateConditionValue('exact', Number.NaN)).toHaveLength(1);
    expect(validateConditionValue('exact', true)).toEqual([]);
    expect(validateConditionValue('exact', { a: 1 })).toHaveLength(1);
    expect(validateConditionValue('in', [1, 'a', false])).toEqual([]);
  });

  it('allows empty values only when asked', () => {
    const draft = { property: 'state_id', operator: 'in', value: [] };
    expect(validateFilterCondition(draft, { schema: WORK_ITEM_FILTER_SCHEMA })).toHaveLength(1);
    expect(
      validateFilterCondition(draft, { schema: WORK_ITEM_FILTER_SCHEMA, allowEmptyValues: true }),
    ).toEqual([]);
  });
});

describe('range bounds', () => {
  it('rejects null and undefined inside range arrays', () => {
    expect(codes(condition('start_date', 'range', ['2024-01-01', null]))).toEqual([
      'range-null-bound',
    ]);
    expect(codes(condition('start_date', 'range', [undefined, '2024-01-01']))).toEqual([
      'range-null-bound',
    ]);
    expect(codes(condition('start_date', 'range', [null, undefined]))).toEqual([
      'range-null-bound',
      'range-null-bound',
    ]);
    // Even in draft mode a half-filled range is not an empty value.
    expect(
      validateFilterCondition(
        { property: 'start_date', operator: 'range', value: ['2024-01-01', undefined] },
        { schema: WORK_ITEM_FILTER_SCHEMA, allowEmptyValues: true },
      ).map((i) => i.code),
    ).toEqual(['range-null-bound']);
  });

  it('rejects null and undefined bounds in builders', () => {
    expect(() =>
      createConditionNode({
        property: 'start_date',
        operator: 'range',
        value: loose(['2024-01-01', null]),
      }),
    ).toThrow(FilterValidationError);
    expect(() =>
      createConditionNode({
        property: 'start_date',
        operator: 'range',
        value: loose([undefined, '2024-01-01']),
      }),
    ).toThrow(FilterValidationError);
    expect(() =>
      buildFilterExpression([
        { property: 'start_date', operator: 'range', value: loose(['2024-01-01', undefined]) },
      ]),
    ).toThrow(FilterValidationError);
    expect(() => assertConditionValueShape('range', [null, null])).toThrow(FilterValidationError);
  });

  it('allows a wholly empty draft range in builders', () => {
    expect(() =>
      createConditionNode({ property: 'start_date', operator: 'range', value: [] }),
    ).not.toThrow();
    expect(() =>
      createConditionNode({ property: 'start_date', operator: 'range', value: undefined }),
    ).not.toThrow();
  });

  it('validates raw bounds', () => {
    const rangeCodes = (value: unknown): TFilterValidationIssueCode[] =>
      codes(condition('start_date', 'range', value));
    expect(rangeCodes(['2024-01-01', '2024-01-01'])).toEqual([]);
    expect(rangeCodes(['2024-01-01T08:00:00', '2024-01-01T09:00:00.5'])).toEqual([]);
    expect(rangeCodes(['2024-12-31', '2024-01-01'])).toEqual(['inverted-range']);
    expect(rangeCodes(['2024-01-01T10:00:00Z', '2024-01-01T09:00:00Z'])).toEqual([
      'inverted-range',
    ]);
    expect(rangeCodes(['2024-13-01', '2024-12-01'])).toEqual(['invalid-range']);
    expect(rangeCodes(['', '2024-12-01'])).toEqual(['invalid-range']);
    expect(rangeCodes(['abc', 'def'])).toEqual(['invalid-range', 'invalid-range']);
    expect(rangeCodes(['10000-01-01', '10000-02-01'])).toEqual(['invalid-range', 'invalid-range']);
    expect(rangeCodes(['2024-01-01'])).toEqual(['invalid-range']);
    expect(rangeCodes(['2024-01-01', '2024-01-02', '2024-01-03'])).toEqual(['invalid-range']);
    expect(rangeCodes('2024-01-01,2024-02-01')).toEqual(['invalid-range']);
    expect(rangeCodes([1, 2])).toEqual(['invalid-range', 'invalid-range']);
  });

  it('validates numeric ranges without a schema', () => {
    expect(validateConditionValue('range', [1, 5])).toEqual([]);
    expect(validateConditionValue('range', ['1.5', '2'])).toEqual([]);
    expect(validateConditionValue('range', [5, 1]).map((i) => i.code)).toEqual(['inverted-range']);
    expect(validateConditionValue('range', [Number.NaN, 1]).map((i) => i.code)).toEqual([
      'invalid-range',
    ]);
    expect(
      validateConditionValue('range', [1, Number.POSITIVE_INFINITY]).map((i) => i.code),
    ).toEqual(['invalid-range']);
    expect(validateConditionValue('range', ['1e999', '2']).map((i) => i.code)).toEqual([
      'invalid-range',
    ]);
    expect(validateConditionValue('range', [1, '2024-01-01']).map((i) => i.code)).toEqual([
      'invalid-range',
    ]);
    expect(validateConditionValue('range', [' 1', '2']).map((i) => i.code)).toEqual([
      'invalid-range',
    ]);
  });

  it('parses bounds by kind', () => {
    expect(parseRangeBound('2024-01-01', 'date')?.kind).toBe('date');
    expect(parseRangeBound('12', 'date')).toBeNull();
    expect(parseRangeBound('2024-01-01', 'number')).toBeNull();
    expect(parseRangeBound(new Date(0))).toBeNull();
  });
});

describe('typed expressions', () => {
  it('validates nodes built by the factories', () => {
    const expression: TFilterExpression<string> = createAndGroupNode(
      [
        createConditionNode(
          { property: 'label_id', operator: 'in', value: ['l1', 'l2'] },
          { generateId },
        ),
        createConditionNode(
          { property: 'created_at', operator: 'range', value: ['2024-01-01', '2024-02-01'] },
          { generateId },
        ),
      ],
      { generateId },
    );
    expect(codes(expression)).toEqual([]);
  });
});

describe('review regressions', () => {
  const rangeCodes = (value: unknown, kind?: 'number' | 'date'): TFilterValidationIssueCode[] =>
    validateConditionValue(
      'range',
      value,
      kind === undefined ? undefined : { operators: ['range'], valueKind: kind },
    ).map((i) => i.code);

  it('compares numeric bounds exactly, beyond double precision', () => {
    for (const bounds of [
      ['9007199254740993', '9007199254740992'],
      ['-9007199254740992', '-9007199254740993'],
      ['0.30000000000000001', '0.3'],
      ['1.0000000000000000001', '1'],
      ['-0.1', '-0.10000000000000001'],
      ['1e-400', '0'],
    ]) {
      expect(rangeCodes(bounds), bounds.join()).toEqual(['inverted-range']);
      expect(rangeCodes(bounds, 'number'), bounds.join()).toEqual(['inverted-range']);
    }
    for (const bounds of [
      ['9007199254740992', '9007199254740993'],
      ['0.3', '0.30000000000000001'],
      ['-0', '0'],
      ['1e2', '100.0'],
      [-1.5, '-1.25'],
    ]) {
      expect(rangeCodes(bounds), bounds.join()).toEqual([]);
    }
    // An exponent too large to hold exactly is malformed, not silently zero.
    expect(rangeCodes(['1e-99999999999999999999', '1'])).toEqual(['invalid-range']);
  });

  it('orders timestamp bounds to any fractional-second precision', () => {
    for (const bounds of [
      ['2024-01-01T08:00:00.9Z', '2024-01-01T08:00:00.1Z'],
      ['2024-01-01T08:00:00.9Z', '2024-01-01T08:00:00.10Z'],
      ['2024-01-01T09:00:00.9+01:00', '2024-01-01T08:00:00.1Z'],
    ]) {
      expect(rangeCodes(bounds), bounds.join()).toEqual(['inverted-range']);
      expect(rangeCodes(bounds, 'date'), bounds.join()).toEqual(['inverted-range']);
    }
    expect(rangeCodes(['2024-01-01T08:00:00.1Z', '2024-01-01T08:00:00.10Z'])).toEqual([]);
    expect(rangeCodes(['2024-01-01T08:00:00.1Z', '2024-01-01T08:00:00.9Z'])).toEqual([]);
  });

  it('rejects holes in value arrays and group children', () => {
    const holeyList: unknown[] = [];
    holeyList[1] = 'a';
    expect(validateConditionValue('in', holeyList)).toEqual([
      { path: 'value[0]', code: 'empty-value', message: 'Value is missing (array hole)' },
    ]);
    expect(() => assertConditionValueShape('in', holeyList)).toThrow(FilterValidationError);

    const holeyRange: unknown[] = [];
    holeyRange[1] = '2024-01-01';
    expect(validateConditionValue('range', holeyRange).map((i) => i.path)).toEqual(['value[0]']);
    expect(rangeCodes(holeyRange)).toEqual(['range-null-bound']);

    const group = { id: 'g', type: 'group', logicalOperator: 'and', children: new Array(1) };
    const result = validateFilterExpression(group);
    expect(result.valid ? [] : result.issues).toEqual([
      { path: 'children[0]', code: 'invalid-node', message: 'Group child is missing (array hole)' },
    ]);
  });

  it('finds duplicate in values by their encoded form', () => {
    const inCodes = (value: unknown, kind?: 'number' | 'boolean'): TFilterValidationIssueCode[] =>
      validateConditionValue(
        'in',
        value,
        kind === undefined ? undefined : { operators: ['in'], valueKind: kind },
      ).map((i) => i.code);
    expect(inCodes([1, '1'])).toEqual(['duplicate-value']);
    expect(inCodes([true, 'true'])).toEqual(['duplicate-value']);
    expect(inCodes(['1', '1.0'])).toEqual([]);
    expect(inCodes(['1', '1.0', 1], 'number')).toEqual(['duplicate-value', 'duplicate-value']);
    expect(inCodes(['9007199254740992', '9007199254740993'], 'number')).toEqual([]);
    expect(inCodes([true, 'true'], 'boolean')).toEqual(['duplicate-value']);
  });
});

describe('exact decimals at the edges', () => {
  const numericSchema = { operators: ['in', 'range'], valueKind: 'number' } as const;

  it('rejects a value whose point position overflows instead of misordering it', () => {
    // 0.01e-9007199254740991 is larger than 0.001e-9007199254740991; both used to land on the
    // same rounded point position and compare equal.
    const bounds = ['0.01e-9007199254740991', '0.001e-9007199254740991'];
    expect(validateConditionValue('range', bounds, numericSchema).map((i) => i.code)).toEqual([
      'invalid-range',
      'invalid-range',
    ]);
    expect(validateConditionValue('range', bounds).map((i) => i.code)).toEqual([
      'invalid-range',
      'invalid-range',
    ]);
    expect(parseExactDecimal('0.01e-9007199254740991')).toBeNull();
    expect(parseExactDecimal('10e9007199254740991')).toBeNull();
    // A point position that still fits is accepted.
    expect(parseExactDecimal('1e-9007199254740990')?.pointIndex).toBe(-9007199254740989);
  });

  it('does not report distinct overflowing in values as duplicates', () => {
    const issues = validateConditionValue(
      'in',
      ['0.01e-9007199254740991', '0.001e-9007199254740991'],
      numericSchema,
    ).map((i) => i.code);
    expect(issues).not.toContain('duplicate-value');
    expect(issues).toEqual(['invalid-value', 'invalid-value']);
  });

  it('parses long runs of zeros in linear time', () => {
    const zeros = '0'.repeat(100_000);
    const cases: [string, ReturnType<typeof parseExactDecimal>][] = [
      [`1.${zeros}`, { negative: false, digits: '1', pointIndex: 1 }],
      [`-1${zeros.slice(0, 300)}`, { negative: true, digits: '1', pointIndex: 301 }],
      [`0.${zeros}1`, { negative: false, digits: '1', pointIndex: -100_000 }],
      [`1.${zeros}1`, { negative: false, digits: `1${zeros}1`, pointIndex: 1 }],
      [`0.${zeros}`, { negative: false, digits: '', pointIndex: 0 }],
    ];
    for (const [text, expected] of cases) {
      const start = performance.now();
      const parsed = parseExactDecimal(text);
      const elapsed = performance.now() - start;
      expect(parsed).toEqual(expected);
      expect(elapsed).toBeLessThan(100);
    }
    const start = performance.now();
    expect(parseExactDecimal(`1${zeros}x`)).toBeNull();
    expect(validateConditionValue('range', [`0.${zeros}1`, `0.${zeros}2`])).toEqual([]);
    expect(performance.now() - start).toBeLessThan(100);
  });
});
