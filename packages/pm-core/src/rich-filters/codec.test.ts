// SPDX-License-Identifier: AGPL-3.0-only
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { MAX_DAY_NUMBER, MIN_DAY_NUMBER, formatDayNumber } from '../gantt/calendar-date.js';
import type { TFilterExpression, TFilterValue } from '../types/rich-filters.js';
import type { SingleOrArray } from '../types/utils.js';
import {
  FilterCodecError,
  decodeFilterValue,
  deserializeFilterExpression,
  encodeFilterValue,
  escapeFilterValueItem,
  fromFilterSearchParams,
  serializeFilterExpression,
  splitEscapedFilterValue,
  toExternalFilter,
  toFilterSearchParams,
  toInternalFilter,
  workItemFiltersAdapter,
} from './codec.js';
import { deepCompareFilterExpressions } from './comparison.js';
import { createAndGroupNode, createConditionNode } from './nodes.js';
import { FilterValidationError, WORK_ITEM_FILTER_SCHEMA } from './validators.js';
import type { TFilterSchema } from './validators.js';

// Deliberately malformed input that the types would otherwise reject.
const loose = (value: unknown): SingleOrArray<TFilterValue> => value as SingleOrArray<TFilterValue>;

// Strings rich in the characters that break naive comma splitting.
const tricky = fc
  .string({
    unit: fc.constantFrom(',', '\\', ' ', 'a', 'b', 'é', '"', '_', '%', '&', '=', '\n'),
    minLength: 1,
    maxLength: 12,
  })
  .filter((s) => s.trim() !== '');

const dateString = fc.integer({ min: MIN_DAY_NUMBER, max: MAX_DAY_NUMBER }).map(formatDayNumber);

describe('escaping', () => {
  it('escapes backslashes and commas', () => {
    expect(escapeFilterValueItem('a,b')).toBe('a\\,b');
    expect(escapeFilterValueItem('a\\b')).toBe('a\\\\b');
    expect(escapeFilterValueItem('x\\')).toBe('x\\\\');
    expect(escapeFilterValueItem('\\,')).toBe('\\\\\\,');
  });

  it('splits only on unescaped commas', () => {
    expect(splitEscapedFilterValue('a\\,b,c')).toEqual(['a,b', 'c']);
    expect(splitEscapedFilterValue('a\\\\,b')).toEqual(['a\\', 'b']);
    expect(splitEscapedFilterValue('')).toEqual(['']);
  });

  it('rejects dangling and unknown escapes', () => {
    expect(() => splitEscapedFilterValue('abc\\')).toThrow(FilterCodecError);
    expect(() => splitEscapedFilterValue('a\\nb')).toThrow(FilterCodecError);
  });

  it('round-trips any item list (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { minLength: 1 }), (items) => {
        expect(splitEscapedFilterValue(items.map(escapeFilterValueItem).join(','))).toEqual(items);
      }),
    );
  });
});

describe('comma-bearing values', () => {
  it('keeps an exact value with commas as one value', () => {
    const encoded = encodeFilterValue('exact', 'Smith, John');
    expect(encoded).toBe('Smith\\, John');
    expect(decodeFilterValue('exact', encoded)).toBe('Smith, John');
  });

  it('keeps an in value with commas as one item', () => {
    const encoded = encodeFilterValue('in', ['a,b', 'c']);
    expect(encoded).toBe('a\\,b,c');
    expect(decodeFilterValue('in', encoded)).toEqual(['a,b', 'c']);
  });

  it('round-trips exact scalars (property)', () => {
    fc.assert(
      fc.property(tricky, (value) => {
        expect(decodeFilterValue('exact', encodeFilterValue('exact', value))).toBe(value);
      }),
    );
  });

  it('round-trips in lists, always as arrays (property)', () => {
    fc.assert(
      fc.property(fc.uniqueArray(tricky, { minLength: 1, maxLength: 6 }), (values) => {
        expect(decodeFilterValue('in', encodeFilterValue('in', values))).toEqual(values);
      }),
    );
  });

  it('round-trips date ranges (property)', () => {
    fc.assert(
      fc.property(dateString, dateString, (a, b) => {
        const range = a <= b ? [a, b] : [b, a];
        expect(decodeFilterValue('range', encodeFilterValue('range', range))).toEqual(range);
      }),
    );
  });

  it('keeps a one-item in list as an array and does not trim', () => {
    expect(decodeFilterValue('in', 'only')).toEqual(['only']);
    expect(decodeFilterValue('in', ' a , b ')).toEqual([' a ', ' b ']);
  });

  it('rejects an exact value with an unescaped comma', () => {
    expect(() => decodeFilterValue('exact', 'a,b')).toThrow(FilterCodecError);
  });

  it('passes exact numbers and booleans through', () => {
    expect(encodeFilterValue('exact', 5)).toBe(5);
    expect(encodeFilterValue('exact', false)).toBe(false);
    expect(decodeFilterValue('exact', 5)).toBe(5);
    expect(decodeFilterValue('in', true)).toEqual([true]);
    expect(encodeFilterValue('in', [1, 2])).toBe('1,2');
    expect(() => decodeFilterValue('exact', Number.NaN)).toThrow(FilterCodecError);
    expect(() => decodeFilterValue('exact', { a: 1 })).toThrow(FilterCodecError);
  });
});

describe('encoding refuses incomplete values', () => {
  it('rejects null and undefined range bounds', () => {
    expect(() => encodeFilterValue('range', loose(['2024-01-01', null]))).toThrow(FilterCodecError);
    expect(() => encodeFilterValue('range', loose([undefined, '2024-01-01']))).toThrow(
      FilterCodecError,
    );
  });

  it('rejects inverted and malformed ranges', () => {
    expect(() => encodeFilterValue('range', ['2024-02-01', '2024-01-01'])).toThrow(
      FilterCodecError,
    );
    expect(() => encodeFilterValue('range', ['2024-02-30', '2024-03-01'])).toThrow(
      FilterCodecError,
    );
    expect(() => encodeFilterValue('range', ['2024-01-01'])).toThrow(FilterCodecError);
  });

  it('rejects empty items and Date objects', () => {
    expect(() => encodeFilterValue('in', ['a', ''])).toThrow(FilterCodecError);
    expect(() => encodeFilterValue('in', [])).toThrow(FilterCodecError);
    expect(() => encodeFilterValue('exact', '')).toThrow(FilterCodecError);
    expect(() => encodeFilterValue('exact', new Date(0))).toThrow(FilterCodecError);
  });
});

describe('external form', () => {
  let counter = 0;
  const generateId = (): string => `id${(counter += 1)}`;

  const sample = (): TFilterExpression<string> =>
    createAndGroupNode(
      [
        createConditionNode({
          property: 'label_id',
          operator: 'in',
          value: ['bug, critical', 'ui'],
        }),
        createConditionNode({ property: 'state_id', operator: 'exact', value: 'Done, really' }),
        createConditionNode({
          property: 'target_date',
          operator: 'range',
          value: ['2024-01-01', '2024-03-31'],
        }),
      ],
      { generateId },
    );

  it('writes Plane-shaped keys and escaped values', () => {
    expect(toExternalFilter(sample())).toEqual({
      and: [
        { label_id__in: 'bug\\, critical,ui' },
        { state_id__exact: 'Done\\, really' },
        { target_date__range: '2024-01-01,2024-03-31' },
      ],
    });
  });

  it('drops empty conditions and returns {} for nothing', () => {
    expect(toExternalFilter(null)).toEqual({});
    const draft = createAndGroupNode([
      createConditionNode({ property: 'label_id', operator: 'in', value: [] }),
      createConditionNode({ property: 'state_id', operator: 'exact', value: 's1' }),
    ]);
    expect(toExternalFilter(draft)).toEqual({ state_id__exact: 's1' });
  });

  it('reads Plane-written filters', () => {
    const parsed = toInternalFilter({
      and: [{ state_id__in: 'a,b' }, { priority__exact: 'high' }],
    });
    expect(
      deepCompareFilterExpressions(
        parsed,
        createAndGroupNode([
          createConditionNode({ property: 'state_id', operator: 'in', value: ['a', 'b'] }),
          createConditionNode({ property: 'priority', operator: 'exact', value: 'high' }),
        ]),
      ),
    ).toBe(true);
    expect(toInternalFilter({})).toBeNull();
    expect(toInternalFilter(null)).toBeNull();
  });

  it('round-trips whole expressions through JSON and query parameters (property)', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(tricky, { minLength: 1, maxLength: 4 }),
        tricky,
        dateString,
        dateString,
        (labels, state, a, b) => {
          const expression = createAndGroupNode([
            createConditionNode({ property: 'label_id', operator: 'in', value: labels }),
            createConditionNode({ property: 'state_id', operator: 'exact', value: state }),
            createConditionNode({
              property: 'start_date',
              operator: 'range',
              value: a <= b ? [a, b] : [b, a],
            }),
          ]);
          const fromJson = deserializeFilterExpression(serializeFilterExpression(expression));
          expect(deepCompareFilterExpressions(fromJson, expression)).toBe(true);
          const query = toFilterSearchParams(expression, 'page=2').toString();
          expect(new URLSearchParams(query).get('page')).toBe('2');
          expect(deepCompareFilterExpressions(fromFilterSearchParams(query), expression)).toBe(
            true,
          );
          expect(
            deepCompareFilterExpressions(
              workItemFiltersAdapter.toInternal(workItemFiltersAdapter.toExternal(expression)),
              expression,
            ),
          ).toBe(true);
        },
      ),
    );
  });

  it('removes the query parameter for an empty filter', () => {
    expect(toFilterSearchParams(null, 'filters=x&page=1').toString()).toBe('page=1');
    expect(fromFilterSearchParams('page=1')).toBeNull();
    expect(fromFilterSearchParams('filters=')).toBeNull();
  });

  it('rejects malformed external input', () => {
    const bad: unknown[] = [
      [],
      'x',
      { and: [] },
      { and: 'x' },
      { or: [{ priority__exact: 'high' }] },
      { priority__exact: 'high', state_id__in: 'a' },
      { nope__exact: 'x' },
      { priority__contains: 'x' },
      { priority: 'high' },
      { __exact: 'x' },
      { priority__: 'x' },
      { priority__exact: 'critical' },
      { state_id__exact: 'a,b' },
      { state_id__in: 'a,,b' },
      { state_id__in: 'a\\' },
      { start_date__range: '2024-01-01' },
      { start_date__range: '2024-01-01,' },
      { start_date__range: '2024-02-01,2024-01-01' },
      { start_date__range: '2024-02-30,2024-03-01' },
      { start_date__exact: '10000-01-01' },
      { state_id__in: { a: 1 } },
    ];
    for (const input of bad) {
      expect(() => toInternalFilter(input), JSON.stringify(input)).toThrow(FilterCodecError);
    }
    expect(() => deserializeFilterExpression('{not json')).toThrow(FilterCodecError);
  });

  it('accepts a custom schema', () => {
    const parsed = toInternalFilter(
      { estimate__range: '1,5' },
      { schema: { estimate: { operators: ['range'], valueKind: 'number' } } },
    );
    expect(parsed && 'value' in parsed ? parsed.value : undefined).toEqual([1, 5]);
  });

  it('uses the supplied id generator', () => {
    const parsed = toInternalFilter({ priority__exact: 'low' }, { generateId: () => 'fixed' });
    expect(parsed?.id).toBe('fixed');
  });
});

describe('review regressions', () => {
  // A condition built without the factory's checks, as a store or a bad caller could hold it.
  const rawCondition = (
    property: string,
    operator: string,
    value: unknown,
    id = `raw-${property}`,
  ): TFilterExpression<string> =>
    ({ id, type: 'condition', property, operator, value }) as TFilterExpression<string>;
  const priorityHigh = (): TFilterExpression<string> =>
    createConditionNode({ property: 'priority', operator: 'exact', value: 'high' });

  it('rejects a range of only null or undefined bounds instead of dropping it', () => {
    for (const value of [
      [null, null],
      [null, undefined],
    ]) {
      const range = rawCondition('created_at', 'range', value);
      expect(() => toExternalFilter(range), JSON.stringify(value)).toThrow(FilterCodecError);
      // Dropping it from an AND group would widen the filter to every work item with high priority.
      const group = createAndGroupNode([priorityHigh(), range]);
      expect(() => toExternalFilter(group)).toThrow(FilterCodecError);
      expect(() => serializeFilterExpression(group)).toThrow(FilterCodecError);
      expect(() => workItemFiltersAdapter.toExternal(group)).toThrow(FilterCodecError);
    }
  });

  it('still drops conditions that are not filled in yet', () => {
    for (const value of [null, undefined, []]) {
      const group = createAndGroupNode([
        priorityHigh(),
        rawCondition('created_at', 'range', value),
      ]);
      expect(toExternalFilter(group), JSON.stringify(value)).toEqual({ priority__exact: 'high' });
      expect(workItemFiltersAdapter.toExternal(group)).toEqual({ priority__exact: 'high' });
    }
  });

  it('the adapter checks the work-item schema when writing, like when reading', () => {
    const critical = createConditionNode({
      property: 'priority',
      operator: 'exact',
      value: 'critical',
    });
    expect(() => workItemFiltersAdapter.toInternal({ priority__exact: 'critical' })).toThrow(
      FilterCodecError,
    );
    expect(() => workItemFiltersAdapter.toExternal(critical)).toThrow(FilterCodecError);
    const unknown = createConditionNode({ property: 'nope', operator: 'exact', value: 'x' });
    expect(() => workItemFiltersAdapter.toExternal(unknown)).toThrow(FilterCodecError);

    // Custom encoding validates only when asked to.
    expect(toExternalFilter(critical)).toEqual({ priority__exact: 'critical' });
    const options = { schema: WORK_ITEM_FILTER_SCHEMA };
    expect(() => toExternalFilter(critical, options)).toThrow(FilterCodecError);
    expect(() => serializeFilterExpression(critical, options)).toThrow(FilterCodecError);
    expect(() => toFilterSearchParams(critical, '', 'filters', options)).toThrow(FilterCodecError);

    const valid = createConditionNode({
      property: 'priority',
      operator: 'in',
      value: ['high', 'low'],
    });
    const roundTrip = workItemFiltersAdapter.toInternal(workItemFiltersAdapter.toExternal(valid));
    expect(roundTrip && deepCompareFilterExpressions(roundTrip, valid)).toBe(true);
  });

  it('round-trips number and boolean values through a schema', () => {
    const schema: TFilterSchema = {
      estimate: { operators: ['exact', 'in', 'range'], valueKind: 'number' },
      done: { operators: ['exact', 'in'], valueKind: 'boolean' },
    };
    const nodes = [
      createConditionNode({ property: 'estimate', operator: 'in', value: [1, 2.5, -3] }),
      createConditionNode({ property: 'estimate', operator: 'exact', value: 5 }),
      createConditionNode({ property: 'estimate', operator: 'range', value: [1, 5] }),
      createConditionNode({ property: 'done', operator: 'in', value: [true, false] }),
      createConditionNode({ property: 'done', operator: 'exact', value: false }),
      // Not exactly representable as numbers: kept as strings, every digit intact.
      createConditionNode({
        property: 'estimate',
        operator: 'range',
        value: ['9007199254740992', '9007199254740993'],
      }),
    ];
    for (const node of nodes) {
      const external = toExternalFilter(node, { schema });
      const decoded = toInternalFilter(external, { schema });
      expect(
        decoded && 'value' in decoded ? decoded.value : undefined,
        JSON.stringify(external),
      ).toEqual('value' in node ? node.value : undefined);
    }
    expect(toInternalFilter({ estimate__in: '1,2' }, { schema })).toMatchObject({ value: [1, 2] });
    expect(toInternalFilter({ done__in: 'true,false' }, { schema })).toMatchObject({
      value: [true, false],
    });
  });

  it('rejects [1, "1"], which would encode as the duplicate "1,1"', () => {
    expect(() =>
      createConditionNode({ property: 'label_id', operator: 'in', value: loose([1, '1']) }),
    ).toThrow(FilterValidationError);
    expect(() => encodeFilterValue('in', loose([1, '1']))).toThrow(FilterCodecError);
    expect(() => toExternalFilter(rawCondition('label_id', 'in', [1, '1']))).toThrow(
      FilterCodecError,
    );
    expect(() => decodeFilterValue('in', '1,1')).not.toThrow();
    expect(() => toInternalFilter({ label_id__in: '1,1' })).toThrow(FilterCodecError);
  });
});

describe('numeric decoding and allowed values', () => {
  const decodedValue = (external: unknown, schema: TFilterSchema): unknown => {
    const decoded = toInternalFilter(external, { schema });
    return decoded && 'value' in decoded ? decoded.value : undefined;
  };

  it('decodes a number only when its exact value equals the text', () => {
    const schema: TFilterSchema = {
      n: { operators: ['exact', 'in', 'range'], valueKind: 'number' },
    };
    // Number('1000000000000000100') is exactly 1000000000000000128 but prints as ...100.
    expect(decodedValue({ n__exact: '1000000000000000100' }, schema)).toBe('1000000000000000100');
    // Exactly a double, but it prints as ...100, so a later encode would change it.
    expect(decodedValue({ n__exact: '1000000000000000128' }, schema)).toBe('1000000000000000128');
    expect(decodedValue({ n__exact: '1e23' }, schema)).toBe('1e23');
    // 0.1 is not exactly a double.
    expect(decodedValue({ n__exact: '0.1' }, schema)).toBe('0.1');
    // One inexact item keeps the whole list as strings, so the list never mixes types.
    expect(decodedValue({ n__in: '1,1000000000000000100' }, schema)).toEqual([
      '1',
      '1000000000000000100',
    ]);
    expect(decodedValue({ n__in: '1.5,2.5,-3,9007199254740991' }, schema)).toEqual([
      1.5, 2.5, -3, 9007199254740991,
    ]);
    expect(decodedValue({ n__exact: '0.375' }, schema)).toBe(0.375);
    for (const text of ['1000000000000000100', '9007199254740993', '0.1', '1e-400']) {
      const value = decodedValue({ n__exact: text }, schema);
      if (typeof value === 'number') {
        expect(BigInt(Math.trunc(value)).toString(), text).toBe(text);
      }
    }
  });

  it('checks allowedValues of a number property in both directions', () => {
    const schema: TFilterSchema = {
      n: { operators: ['exact', 'in'], valueKind: 'number', allowedValues: ['1'] },
    };
    expect(() => toInternalFilter({ n__exact: '2' }, { schema })).toThrow(FilterCodecError);
    expect(() => toInternalFilter({ n__in: '1,2' }, { schema })).toThrow(FilterCodecError);
    expect(() =>
      toExternalFilter(createConditionNode({ property: 'n', operator: 'exact', value: 2 }), {
        schema,
      }),
    ).toThrow(FilterCodecError);
    // The same number written differently is allowed.
    expect(decodedValue({ n__exact: '1.0' }, schema)).toBe(1);
    expect(decodedValue({ n__exact: '1' }, schema)).toBe(1);
    expect(
      toExternalFilter(createConditionNode({ property: 'n', operator: 'exact', value: 1 }), {
        schema,
      }),
    ).toEqual({ n__exact: 1 });
  });

  it('checks allowedValues against both range bounds in both directions', () => {
    const schema: TFilterSchema = {
      n: { operators: ['range'], valueKind: 'number', allowedValues: ['1', '2'] },
      d: { operators: ['range'], valueKind: 'date', allowedValues: ['2024-01-01', '2024-01-05'] },
    };
    expect(() => toInternalFilter({ n__range: '1,3' }, { schema })).toThrow(FilterCodecError);
    expect(() => toInternalFilter({ n__range: '0,2' }, { schema })).toThrow(FilterCodecError);
    expect(() => toInternalFilter({ d__range: '2024-01-02,2024-01-03' }, { schema })).toThrow(
      FilterCodecError,
    );
    expect(() =>
      toExternalFilter(createConditionNode({ property: 'n', operator: 'range', value: [2, 3] }), {
        schema,
      }),
    ).toThrow(FilterCodecError);
    expect(() =>
      toExternalFilter(
        createConditionNode({
          property: 'd',
          operator: 'range',
          value: ['2024-01-01', '2024-01-03'],
        }),
        { schema },
      ),
    ).toThrow(FilterCodecError);
    expect(decodedValue({ n__range: '1,2.0' }, schema)).toEqual([1, 2]);
    expect(decodedValue({ d__range: '2024-01-01,2024-01-05' }, schema)).toEqual([
      '2024-01-01',
      '2024-01-05',
    ]);
  });

  it('checks allowedValues of a boolean property', () => {
    const schema: TFilterSchema = {
      done: { operators: ['exact'], valueKind: 'boolean', allowedValues: ['true'] },
    };
    expect(decodedValue({ done__exact: 'true' }, schema)).toBe(true);
    expect(() => toInternalFilter({ done__exact: 'false' }, { schema })).toThrow(FilterCodecError);
    expect(() =>
      toExternalFilter(createConditionNode({ property: 'done', operator: 'exact', value: false }), {
        schema,
      }),
    ).toThrow(FilterCodecError);
  });
});
