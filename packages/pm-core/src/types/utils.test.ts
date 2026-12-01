// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, expectTypeOf, it } from 'vitest';

import { createConditionNode } from '../rich-filters/nodes.js';
import { toFilterArray } from '../rich-filters/values.js';
import type { TFilterValue } from './rich-filters.js';
import type { SingleOrArray } from './utils.js';

// These checks run in `typecheck`: an assignment the type rejects fails with TS2322 there.
describe('SingleOrArray', () => {
  it('accepts a list that holds both booleans', () => {
    const both: SingleOrArray<boolean> = [true, false];
    const single: SingleOrArray<boolean> = false;
    expectTypeOf<boolean[]>().toExtend<SingleOrArray<boolean>>();
    expectTypeOf<SingleOrArray<boolean>>().toExtend<boolean | boolean[]>();
    const node = createConditionNode({ property: 'done', operator: 'in', value: [true, false] });
    expect([both, single, node.value]).toEqual([[true, false], false, [true, false]]);
  });

  it('keeps a list of one boolean literal to that literal', () => {
    // @ts-expect-error `SingleOrArray<true>` takes only `true`.
    const onlyTrue: SingleOrArray<true> = [false];
    // @ts-expect-error `SingleOrArray<false>` takes only `false`.
    const onlyFalse: SingleOrArray<false> = [true];
    // @ts-expect-error The same holds through `toFilterArray`.
    const viaValues = toFilterArray<true>([false]);
    // @ts-expect-error `SingleOrArray` takes one type argument, so callers cannot widen it.
    const widened: SingleOrArray<true, boolean> = [false];
    expect([onlyTrue, onlyFalse, viaValues, widened]).toEqual([[false], [true], [false], [false]]);
  });

  it('keeps nullable scalars and one item type per list', () => {
    const empty: SingleOrArray<string | null> = null;
    const list: SingleOrArray<string | null> = ['a'];
    expectTypeOf<SingleOrArray<string | null>>().toEqualTypeOf<string | string[] | null>();
    expectTypeOf<SingleOrArray<null>>().toEqualTypeOf<null>();
    // @ts-expect-error A list must not mix strings and numbers.
    const mixed: SingleOrArray<TFilterValue> = ['a', 1];
    expect([empty, list, mixed]).toEqual([null, ['a'], ['a', 1]]);
  });
});
