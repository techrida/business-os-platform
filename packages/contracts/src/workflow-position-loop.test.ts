import { describe, expect, it } from 'vitest';

import {
  positionLoopOf,
  stepWithoutApproverWarning,
  WorkflowRuleSchema,
  WorkflowSaveWarningSchema,
  WorkflowSpecSchema,
  WorkflowWriteSpecSchema,
  type WorkflowRule,
} from './approvals.js';

/** A rule that adds step `id`, placed after step `after` (or at the end). */
const rule = (id: string, after: string): WorkflowRule =>
  WorkflowRuleSchema.parse({
    id,
    when: { field: 'amountNpr', op: 'gt', value: '1' },
    add: { id, kind: 'role', role: 'finance', reason: 'r' },
    position: after === 'end' ? 'end' : { after },
    reason: 'r',
  });

/** Rule steps a and b placed after each other. */
const loopSpec = {
  documentType: 't',
  steps: [{ id: 'base', kind: 'role', role: 'finance', reason: 'r' }],
  rules: [rule('a', 'b'), rule('b', 'a')],
};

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

  it('the write schema refuses a loop and names every rule in it', () => {
    const parsed = WorkflowWriteSpecSchema.safeParse(loopSpec);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ['rules', 0, 'position'],
          message: 'steps are placed after each other in a loop: a -> b -> a',
        }),
        expect.objectContaining({
          path: ['rules', 1, 'position'],
          message: 'steps are placed after each other in a loop: b -> a -> b',
        }),
      ]),
    );
  });

  it('the read schema still accepts a stored spec with a loop', () => {
    expect(WorkflowSpecSchema.safeParse(loopSpec).success).toBe(true);
  });

  it('stepWithoutApproverWarning gives the fixed sentence', () => {
    const warning = stepWithoutApproverWarning('finance');
    expect(warning).toEqual({
      code: 'step_without_approver',
      stepId: 'finance',
      message: 'No one can approve step "finance" right now.',
    });
    expect(WorkflowSaveWarningSchema.parse(warning)).toEqual(warning);
  });
});
