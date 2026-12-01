/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/types/src/utils.ts.
// Modified for Business OS, 2026-12: only the helper types the PM core uses; `SingleOrArray` keeps
// `boolean` whole so a list can hold both `true` and `false`.

export type CompleteOrEmpty<T> = T | Record<string, never>;

/**
 * One value or a list of values of one type. Distributes over a union, so a list never mixes types
 * (`SingleOrArray<string | number>` takes `string[]` or `number[]`, not `(string | number)[]`),
 * except that `boolean` stays whole: `SingleOrArray<boolean>` takes `[true, false]`. `null` and
 * `undefined` are only ever scalars.
 */
export type SingleOrArray<T> = T extends null | undefined
  ? T
  : T | T[] | (T extends boolean ? boolean[] : never);
