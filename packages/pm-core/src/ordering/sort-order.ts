/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): `handleSortOrder` in
// apps/web/components/issues/issue-layouts/utils.tsx.
// Modified for Business OS, 2026-12: decoupled from MobX stores and the drag-and-drop instruction
// types; the midpoint is computed as `prev + (next - prev) / 2`; every result is checked to sit
// strictly between its neighbours and inside ±Number.MAX_SAFE_INTEGER, and a result that cannot is
// reported as `rebalance-required` instead of returning a duplicate or inverted sort order; a drop
// below any item (not only the last) inserts after it; adds `rebalanceSortOrders` with validated
// options.

/** Gap Plane leaves between neighbouring sort orders (`sortOrderDefaultValue`). */
export const SORT_ORDER_STEP = 65_535;

/**
 * Smallest gap, relative to the size of the neighbours, that a midpoint may split. Below it the list
 * has used up most of its double precision (about 32 halvings of `SORT_ORDER_STEP`) and should be
 * rebalanced while there is still room.
 */
export const SORT_ORDER_RELATIVE_EPSILON = 2 ** -32;

export type SortOrderFailureReason =
  /** The neighbours are too close (or equal) to place a value between them. */
  | 'rebalance-required'
  /** A neighbour is not a finite number, or the neighbours are in the wrong order. */
  | 'invalid-input';

export type SortOrderResult =
  | { readonly ok: true; readonly sortOrder: number }
  | { readonly ok: false; readonly reason: SortOrderFailureReason };

const ok = (sortOrder: number): SortOrderResult => ({ ok: true, sortOrder });
const fail = (reason: SortOrderFailureReason): SortOrderResult => ({ ok: false, reason });

const inSafeRange = (value: number): boolean =>
  Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;

const isValidStep = (step: number): boolean => Number.isFinite(step) && step > 0;

/** A sort order strictly between `prev` and `next`, or the reason there is none. */
export const sortOrderBetween = (prev: number, next: number): SortOrderResult => {
  if (!Number.isFinite(prev) || !Number.isFinite(next)) return fail('invalid-input');
  if (prev > next) return fail('invalid-input');
  if (prev === next) return fail('rebalance-required');
  const gap = next - prev;
  const scale = Math.max(1, Math.abs(prev), Math.abs(next));
  if (!Number.isFinite(gap) || gap < scale * SORT_ORDER_RELATIVE_EPSILON) {
    // An infinite gap means the neighbours sit near ±Number.MAX_VALUE, outside the safe range.
    return fail('rebalance-required');
  }
  const mid = prev + gap / 2;
  if (!(prev < mid && mid < next) || !inSafeRange(mid)) return fail('rebalance-required');
  return ok(mid);
};

/** A sort order `step` below `next`, for an insert at the top of a list. */
export const sortOrderBefore = (next: number, step: number = SORT_ORDER_STEP): SortOrderResult => {
  if (!Number.isFinite(next) || !isValidStep(step)) return fail('invalid-input');
  const value = next - step;
  // At large magnitudes the step can vanish (value === next) or leave the safe range.
  if (!(value < next) || !inSafeRange(value)) return fail('rebalance-required');
  return ok(value);
};

/** A sort order `step` above `prev`, for an insert at the bottom of a list. */
export const sortOrderAfter = (prev: number, step: number = SORT_ORDER_STEP): SortOrderResult => {
  if (!Number.isFinite(prev) || !isValidStep(step)) return fail('invalid-input');
  const value = prev + step;
  if (!(value > prev) || !inSafeRange(value)) return fail('rebalance-required');
  return ok(value);
};

/**
 * A sort order for an item placed between two optional neighbours: the midpoint when both exist,
 * one step past the only neighbour, or `SORT_ORDER_STEP` in an empty list.
 */
export const sortOrderForPosition = (
  prev: number | undefined,
  next: number | undefined,
): SortOrderResult => {
  if (prev === undefined) return next === undefined ? ok(SORT_ORDER_STEP) : sortOrderBefore(next);
  if (next === undefined) return sortOrderAfter(prev);
  return sortOrderBetween(prev, next);
};

export interface DropSortOrderParams {
  /** Ids of the items in the destination list, in display order. */
  destinationIds: readonly string[];
  /** Id of the item the dragged item is dropped on, if any. */
  destinationId?: string | undefined;
  /** Sort order of an item in the destination list. */
  getSortOrder: (id: string) => number | undefined;
  /** With no `destinationId`, insert at the top instead of the bottom. */
  shouldAddAtTop?: boolean;
  /** The drop is below `destinationId` (Plane's `reorder-below` instruction). */
  canAddBelow?: boolean;
}

/**
 * Sort order for a drop into a list (Plane's `handleSortOrder`). Returns `undefined` when
 * `destinationId` is not in the list or a needed neighbour's sort order cannot be found, where Plane
 * returned `{}`.
 */
export const getSortOrderForDrop = ({
  destinationIds,
  destinationId,
  getSortOrder,
  shouldAddAtTop = false,
  canAddBelow = false,
}: DropSortOrderParams): SortOrderResult | undefined => {
  if (destinationIds.length === 0) return ok(SORT_ORDER_STEP);

  let destinationIndex =
    destinationId !== undefined
      ? destinationIds.indexOf(destinationId)
      : shouldAddAtTop
        ? 0
        : destinationIds.length;
  // An id that is not in the list has no neighbours to place against.
  if (destinationIndex === -1) return undefined;

  // Dropped below an item: insert after it, between it and the next item (or at the end).
  if (canAddBelow && destinationId !== undefined) destinationIndex += 1;

  const sortOrderAt = (index: number): number | undefined => {
    const id = destinationIds[index];
    return id === undefined ? undefined : getSortOrder(id);
  };

  if (destinationIndex === 0) {
    const first = sortOrderAt(0);
    return first === undefined ? undefined : sortOrderBefore(first);
  }
  if (destinationIndex === destinationIds.length) {
    const last = sortOrderAt(destinationIds.length - 1);
    return last === undefined ? undefined : sortOrderAfter(last);
  }
  const top = sortOrderAt(destinationIndex - 1);
  const bottom = sortOrderAt(destinationIndex);
  if (top === undefined || bottom === undefined) return undefined;
  return sortOrderBetween(top, bottom);
};

/** Largest length a JavaScript array can have. */
const MAX_ARRAY_LENGTH = 2 ** 32 - 1;

export interface RebalanceOptions {
  /** First sort order. Defaults to `SORT_ORDER_STEP`. */
  start?: number;
  /** Gap between neighbours. Defaults to `SORT_ORDER_STEP`. */
  step?: number;
}

/**
 * `count` evenly spaced sort orders: `start`, `start + step`, ... Throws `RangeError` when `count` is
 * not a non-negative integer or is longer than an array can be, `start` or `step` is not finite,
 * `step` is not positive, any value leaves ±Number.MAX_SAFE_INTEGER, or the step is too small for
 * the values to stay distinct.
 */
export const rebalanceSortOrders = (count: number, options: RebalanceOptions = {}): number[] => {
  const start = options.start ?? SORT_ORDER_STEP;
  const step = options.step ?? SORT_ORDER_STEP;
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError('Rebalance count must be a non-negative safe integer');
  }
  if (count > MAX_ARRAY_LENGTH) {
    throw new RangeError(`Rebalance count must be at most ${MAX_ARRAY_LENGTH}`);
  }
  if (!Number.isFinite(start)) throw new RangeError('Rebalance start must be a finite number');
  if (!isValidStep(step)) throw new RangeError('Rebalance step must be a positive finite number');
  if (count === 0) return [];
  const last = start + step * (count - 1);
  if (!inSafeRange(start) || !inSafeRange(last)) {
    throw new RangeError('Rebalanced sort orders must stay within ±Number.MAX_SAFE_INTEGER');
  }
  const orders: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const value = start + step * index;
    const previous = orders[orders.length - 1];
    if (previous !== undefined && !(value > previous)) {
      throw new RangeError('Rebalance step is too small to keep sort orders distinct');
    }
    orders.push(value);
  }
  return orders;
};

/** Whether every sort order is finite, safe, and strictly greater than the one before it. */
export const isStrictlyIncreasing = (orders: readonly number[]): boolean =>
  orders.every((value, index) => {
    if (!inSafeRange(value)) return false;
    const previous = orders[index - 1];
    return previous === undefined || value > previous;
  });
