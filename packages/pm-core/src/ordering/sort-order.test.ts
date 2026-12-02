// SPDX-License-Identifier: AGPL-3.0-only
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  SORT_ORDER_RELATIVE_EPSILON,
  SORT_ORDER_STEP,
  getSortOrderForDrop,
  isStrictlyIncreasing,
  rebalanceSortOrders,
  sortOrderAfter,
  sortOrderBefore,
  sortOrderBetween,
  sortOrderForPosition,
} from './sort-order.js';
import type { SortOrderResult } from './sort-order.js';

const value = (result: SortOrderResult | undefined): number => {
  if (!result?.ok) throw new Error(`expected a sort order, got ${JSON.stringify(result)}`);
  return result.sortOrder;
};

describe('sortOrderBetween', () => {
  it('returns the midpoint', () => {
    expect(value(sortOrderBetween(65_535, 131_070))).toBe(98_302.5);
    expect(value(sortOrderBetween(-10, 10))).toBe(0);
  });

  it('signals a rebalance for equal neighbours instead of a duplicate', () => {
    expect(sortOrderBetween(5, 5)).toEqual({ ok: false, reason: 'rebalance-required' });
  });

  it('rejects inverted and non-finite neighbours', () => {
    expect(sortOrderBetween(10, 5)).toEqual({ ok: false, reason: 'invalid-input' });
    expect(sortOrderBetween(Number.NaN, 5)).toEqual({ ok: false, reason: 'invalid-input' });
    expect(sortOrderBetween(0, Number.POSITIVE_INFINITY)).toEqual({
      ok: false,
      reason: 'invalid-input',
    });
  });

  it('detects precision exhaustion between adjacent doubles', () => {
    expect(sortOrderBetween(1, 1 + Number.EPSILON)).toEqual({
      ok: false,
      reason: 'rebalance-required',
    });
    const big = 2 ** 52;
    expect(sortOrderBetween(big, big + 1)).toEqual({ ok: false, reason: 'rebalance-required' });
  });

  it('signals a rebalance once the gap falls below the relative epsilon', () => {
    const prev = 1_000_000;
    const tiny = prev * SORT_ORDER_RELATIVE_EPSILON * 0.5;
    expect(sortOrderBetween(prev, prev + tiny)).toEqual({
      ok: false,
      reason: 'rebalance-required',
    });
    expect(sortOrderBetween(prev, prev + prev * SORT_ORDER_RELATIVE_EPSILON * 4).ok).toBe(true);
  });

  it('does not overflow near the edges of the double range', () => {
    expect(sortOrderBetween(-Number.MAX_VALUE, Number.MAX_VALUE)).toEqual({
      ok: false,
      reason: 'rebalance-required',
    });
    expect(sortOrderBetween(Number.MAX_SAFE_INTEGER - 1e8, Number.MAX_SAFE_INTEGER)).toEqual({
      ok: true,
      sortOrder: Number.MAX_SAFE_INTEGER - 5e7,
    });
    // A gap of 4 at this size is below the relative epsilon: rebalance while there is room.
    expect(sortOrderBetween(Number.MAX_SAFE_INTEGER - 4, Number.MAX_SAFE_INTEGER)).toEqual({
      ok: false,
      reason: 'rebalance-required',
    });
    expect(sortOrderBetween(1e300, 2e300)).toEqual({ ok: false, reason: 'rebalance-required' });
  });

  it('repeated inserts at one spot end in rebalance-required, never a duplicate (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1_000_000, max: 1_000_000 }),
        fc.boolean(),
        (start, towardsLower) => {
          let lower = start;
          let upper = start + SORT_ORDER_STEP;
          for (let i = 0; i < 2000; i += 1) {
            const result = sortOrderBetween(lower, upper);
            if (!result.ok) {
              expect(result.reason).toBe('rebalance-required');
              return;
            }
            expect(result.sortOrder).toBeGreaterThan(lower);
            expect(result.sortOrder).toBeLessThan(upper);
            if (towardsLower) upper = result.sortOrder;
            else lower = result.sortOrder;
          }
          throw new Error('precision never ran out');
        },
      ),
    );
  });

  it('any result sits strictly between finite neighbours (property)', () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true }), fc.double({ noNaN: true }), (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const result = sortOrderBetween(lo, hi);
        if (result.ok) {
          expect(result.sortOrder).toBeGreaterThan(lo);
          expect(result.sortOrder).toBeLessThan(hi);
          expect(Math.abs(result.sortOrder)).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
        }
      }),
    );
  });
});

describe('top and bottom inserts', () => {
  it('steps by SORT_ORDER_STEP', () => {
    expect(value(sortOrderBefore(65_535))).toBe(0);
    expect(value(sortOrderAfter(65_535))).toBe(131_070);
  });

  it('signals a rebalance when the step would vanish or leave the safe range', () => {
    expect(sortOrderAfter(Number.MAX_SAFE_INTEGER - 10)).toEqual({
      ok: false,
      reason: 'rebalance-required',
    });
    expect(sortOrderBefore(-Number.MAX_SAFE_INTEGER + 10)).toEqual({
      ok: false,
      reason: 'rebalance-required',
    });
    expect(sortOrderAfter(1e300)).toEqual({ ok: false, reason: 'rebalance-required' });
    expect(sortOrderBefore(1e300, 1)).toEqual({ ok: false, reason: 'rebalance-required' });
  });

  it('rejects bad steps', () => {
    expect(sortOrderAfter(0, 0)).toEqual({ ok: false, reason: 'invalid-input' });
    expect(sortOrderAfter(0, -1)).toEqual({ ok: false, reason: 'invalid-input' });
    expect(sortOrderBefore(0, Number.NaN)).toEqual({ ok: false, reason: 'invalid-input' });
  });

  it('chooses by neighbours present', () => {
    expect(value(sortOrderForPosition(undefined, undefined))).toBe(SORT_ORDER_STEP);
    expect(value(sortOrderForPosition(undefined, 100))).toBe(100 - SORT_ORDER_STEP);
    expect(value(sortOrderForPosition(100, undefined))).toBe(100 + SORT_ORDER_STEP);
    expect(value(sortOrderForPosition(100, 200))).toBe(150);
  });
});

describe('getSortOrderForDrop (Plane handleSortOrder)', () => {
  const orders: Record<string, number> = { a: 100, b: 200, c: 300 };
  const getSortOrder = (id: string): number | undefined => orders[id];
  const ids = ['a', 'b', 'c'];

  it('uses the default value in an empty list', () => {
    expect(value(getSortOrderForDrop({ destinationIds: [], getSortOrder }))).toBe(65_535);
  });

  it('places on top of the first item, between items, and at the end', () => {
    expect(
      value(getSortOrderForDrop({ destinationIds: ids, destinationId: 'a', getSortOrder })),
    ).toBe(100 - 65_535);
    expect(
      value(getSortOrderForDrop({ destinationIds: ids, destinationId: 'b', getSortOrder })),
    ).toBe(150);
    expect(value(getSortOrderForDrop({ destinationIds: ids, getSortOrder }))).toBe(300 + 65_535);
    expect(
      value(getSortOrderForDrop({ destinationIds: ids, getSortOrder, shouldAddAtTop: true })),
    ).toBe(100 - 65_535);
  });

  it('appends when dropped below the last item', () => {
    expect(
      value(
        getSortOrderForDrop({
          destinationIds: ids,
          destinationId: 'c',
          getSortOrder,
          canAddBelow: true,
        }),
      ),
    ).toBe(300 + 65_535);
  });

  it('places a drop below any item between it and the next item', () => {
    const below = (destinationId: string): number =>
      value(
        getSortOrderForDrop({
          destinationIds: ids,
          destinationId,
          getSortOrder,
          canAddBelow: true,
        }),
      );
    expect(below('a')).toBe(150);
    expect(below('b')).toBe(250);
    expect(below('c')).toBe(300 + 65_535);
  });

  it('returns undefined for an unknown id or a missing neighbour', () => {
    expect(
      getSortOrderForDrop({ destinationIds: ids, destinationId: 'zz', getSortOrder }),
    ).toBeUndefined();
    expect(
      getSortOrderForDrop({ destinationIds: ['a', 'x'], destinationId: 'x', getSortOrder }),
    ).toBeUndefined();
  });

  it('reports exhausted precision instead of a duplicate', () => {
    const tight: Record<string, number> = { a: 1, b: 1 + Number.EPSILON };
    expect(
      getSortOrderForDrop({
        destinationIds: ['a', 'b'],
        destinationId: 'b',
        getSortOrder: (id) => tight[id],
      }),
    ).toEqual({ ok: false, reason: 'rebalance-required' });
  });
});

describe('rebalanceSortOrders', () => {
  it('spaces orders evenly from the defaults', () => {
    expect(rebalanceSortOrders(3)).toEqual([65_535, 131_070, 196_605]);
    expect(rebalanceSortOrders(0)).toEqual([]);
    expect(rebalanceSortOrders(2, { start: -5, step: 2.5 })).toEqual([-5, -2.5]);
  });

  it('rejects invalid counts', () => {
    for (const count of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => rebalanceSortOrders(count), String(count)).toThrow(RangeError);
    }
  });

  it('rejects a count longer than any array can be, before allocating', () => {
    expect(() => rebalanceSortOrders(2 ** 32, { start: 0, step: 1 })).toThrow(/at most 4294967295/);
  });

  it('rejects invalid start and step values', () => {
    expect(() => rebalanceSortOrders(2, { start: Number.NaN })).toThrow(RangeError);
    expect(() => rebalanceSortOrders(2, { start: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => rebalanceSortOrders(2, { step: 0 })).toThrow(RangeError);
    expect(() => rebalanceSortOrders(2, { step: -1 })).toThrow(RangeError);
    expect(() => rebalanceSortOrders(2, { step: Number.NaN })).toThrow(RangeError);
  });

  it('rejects results outside ±MAX_SAFE_INTEGER', () => {
    expect(() => rebalanceSortOrders(3, { start: Number.MAX_SAFE_INTEGER - 1, step: 1 })).toThrow(
      RangeError,
    );
    expect(() => rebalanceSortOrders(2, { start: -Number.MAX_SAFE_INTEGER - 2 })).toThrow(
      RangeError,
    );
    expect(() => rebalanceSortOrders(1_000_000, { step: 1e12 })).toThrow(RangeError);
    expect(rebalanceSortOrders(2, { start: Number.MAX_SAFE_INTEGER - 1, step: 1 })).toEqual([
      Number.MAX_SAFE_INTEGER - 1,
      Number.MAX_SAFE_INTEGER,
    ]);
  });

  it('rejects a step too small to keep values distinct', () => {
    expect(() => rebalanceSortOrders(3, { start: 2 ** 52, step: 0.25 })).toThrow(RangeError);
  });

  it('valid options always give strictly increasing safe orders (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: -1e12, max: 1e12 }),
        fc.integer({ min: 1, max: 1e9 }),
        (count, start, step) => {
          try {
            const orders = rebalanceSortOrders(count, { start, step });
            expect(orders).toHaveLength(count);
            expect(isStrictlyIncreasing(orders)).toBe(true);
          } catch (error) {
            expect(error).toBeInstanceOf(RangeError);
            expect(start + step * (count - 1)).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
          }
        },
      ),
    );
  });

  it('checks sequences', () => {
    expect(isStrictlyIncreasing([1, 2, 3])).toBe(true);
    expect(isStrictlyIncreasing([1, 1])).toBe(false);
    expect(isStrictlyIncreasing([2, 1])).toBe(false);
    expect(isStrictlyIncreasing([Number.NaN])).toBe(false);
  });
});
