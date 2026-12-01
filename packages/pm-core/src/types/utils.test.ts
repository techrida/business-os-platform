// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, expectTypeOf, it } from 'vitest';

import { createConditionNode } from '../rich-filters/nodes.js';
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
