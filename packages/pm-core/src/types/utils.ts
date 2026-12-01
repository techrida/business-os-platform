/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/types/src/utils.ts.
// Modified for Business OS, 2026-12: only the helper types the PM core uses; `SingleOrArray` lets a
// list hold both `true` and `false` when the type allows both.

export type CompleteOrEmpty<T> = T | Record<string, never>;

/**
 * One value or a list of values of one type. Distributes over a union, so a list never mixes types
 * (`SingleOrArray<string | number>` takes `string[]` or `number[]`, not `(string | number)[]`),
 * except that a list of booleans may hold every boolean the whole type allows:
 * `SingleOrArray<boolean>` takes `[true, false]`, while `SingleOrArray<true>` takes only `true[]`.
 * `null` and `undefined` are only ever scalars.
 *
 * Keep the top level a single conditional on `T`: a top-level union instead makes calls such as
 * `createConditionNode({ value: ['1', '2'] })` infer the literal union rather than `string`, and the
 * list then splits into `'1'[] | '2'[]` (the codec and operations tests catch this).
 */
export type SingleOrArray<T> = DistributedSingleOrArray<T>;

// `All` keeps the whole `T` while the conditional distributes over `T`. It stays private so callers
// cannot widen the boolean list with a second argument.
type DistributedSingleOrArray<T, All = T> = T extends null | undefined
  ? T
  : T | T[] | (T extends boolean ? Extract<All, boolean>[] : never);
