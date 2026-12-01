/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/utils/src/rich-filters/values/core.ts.
// Modified for Business OS, 2026-12: `toFilterArray` also drops `null`/`undefined` items inside an
// array, so its result really is `NonNullable<V>[]`.

import type { TFilterValue } from '../types/rich-filters.js';
import type { SingleOrArray } from '../types/utils.js';

/** A value as an array of its set items; empty for `null`/`undefined`. */
export const toFilterArray = <V extends TFilterValue>(
  value: SingleOrArray<V>,
): NonNullable<V>[] => {
  if (value === null || value === undefined) return [];
  const items: readonly V[] = Array.isArray(value) ? (value as V[]) : [value as V];
  return items.filter((item): item is NonNullable<V> => item !== null && item !== undefined);
};

/** Number of items in a value: 0 for `null`/`undefined`, 1 for a scalar. */
export const getFilterValueLength = <V extends TFilterValue>(value: SingleOrArray<V>): number => {
  if (value === null || value === undefined) return 0;
  return Array.isArray(value) ? value.length : 1;
};
