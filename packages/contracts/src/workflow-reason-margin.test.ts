// R-81.2: a workflow reason is shown to every approver and kept in the audit trail, so it may not name the quotation
// margin. The write schema refuses the placeholders on save, where the editor shows the message.
import { describe, expect, it } from 'vitest';

import { WorkflowWriteSpecSchema } from './approvals.js';

const step = { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance approves' };
const rule = {
  id: 'margin',
  when: { field: 'nonStandardTerms', op: 'eq', value: true },
  add: { id: 'management', kind: 'role', role: 'management', reason: 'Management approves' },
  reason: 'Non-standard terms',
};

describe('WorkflowWriteSpecSchema reason templates (R-81.2)', () => {
  it.each([
    [
      'a base step reason',
      { steps: [{ ...step, reason: 'Margin {marginPct}%' }], rules: [rule] },
      ['steps', 0, 'reason'],
    ],
    [
      'a rule reason',
      { steps: [step], rules: [{ ...rule, reason: 'Known: {marginKnown}' }] },
      ['rules', 0, 'reason'],
    ],
    [
      "a rule step's reason",
      { steps: [step], rules: [{ ...rule, add: { ...rule.add, reason: 'NPR {marginPct}' } }] },
      ['rules', 0, 'add', 'reason'],
    ],
  ])('refuses a reason that names the margin in %s', (_name, body, path) => {
    const parsed = WorkflowWriteSpecSchema.safeParse({
      documentType: 'quotation_version',
      ...body,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({ path, message: "This reason can't show the margin." }),
    ]);
  });

  it('accepts other placeholders and the word margin', () => {
    const parsed = WorkflowWriteSpecSchema.safeParse({
      documentType: 'quotation_version',
      steps: [{ ...step, reason: 'Discount {effectiveDiscountPct}% hurts the margin' }],
      rules: [rule],
    });
    expect(parsed.success).toBe(true);
  });
});
