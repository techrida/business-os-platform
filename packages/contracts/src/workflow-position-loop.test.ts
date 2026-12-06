import { describe, expect, it } from 'vitest';

import { positionLoopOf, WorkflowRuleSchema, type WorkflowRule } from './approvals';

/** A rule that adds step `id`, placed after step `after` (or at the end). */
const rule = (id: string, after: string): WorkflowRule =>
  WorkflowRuleSchema.parse({
    id,
    when: { field: 'amountNpr', op: 'gt', value: '1' },
    add: { id, kind: 'role', role: 'finance', reason: 'r' },
    position: after === 'end' ? 'end' : { after },
    reason: 'r',
  });

describe('workflow position loop', () => {
  it.each<[WorkflowRule[], number, string[] | null]>([
    [[rule('a', 'a')], 0, ['a']],
    [[rule('a', 'b'), rule('b', 'a')], 0, ['a', 'b']],
    [[rule('a', 'b'), rule('b', 'a')], 1, ['b', 'a']],
    [[rule('a', 'b'), rule('b', 'c'), rule('c', 'a')], 0, ['a', 'b', 'c']],
    [[rule('a', 'base')], 0, null],
    [[rule('a', 'b'), rule('b', 'end')], 0, null],
    [[rule('a', 'b'), rule('b', 'base')], 0, null],
    [[rule('x', 'a'), rule('a', 'b'), rule('b', 'a')], 0, null],
    [[rule('a', 'end')], 0, null],
  ])('positionLoopOf finds a loop through the rule and nothing else', (rules, index, expected) => {
    expect(positionLoopOf(rules, index)).toEqual(expected);
  });
});
