// X-W01 follow-up: a user step names a person by user id. The write schema refuses any other text, so a typo never
// reaches the uuid column the route preview reads (Postgres 22P02, a 500).
import { describe, expect, it } from 'vitest';

import { WorkflowWriteSpecSchema } from './approvals.js';

const person = '11111111-1111-4111-8111-111111111111';
const when = { field: 'amountNpr', op: 'gt', value: '1' };

describe('WorkflowWriteSpecSchema user steps', () => {
  it.each([
    [
      'a base step',
      { steps: [{ id: 'u', kind: 'user', user: 'not-a-user-id', reason: 'Named' }], rules: [] },
      ['steps', 0, 'user'],
    ],
    [
      "a rule's step",
      {
        steps: [{ id: 'u', kind: 'user', user: person, reason: 'Named' }],
        rules: [
          {
            id: 'big',
            when,
            add: { id: 'v', kind: 'user', user: 'mina', reason: 'Named' },
            reason: 'Big',
          },
        ],
      },
      ['rules', 0, 'add', 'user'],
    ],
  ])('refuses a user that is not a user id in %s', (_name, body, path) => {
    const parsed = WorkflowWriteSpecSchema.safeParse({ documentType: 'test_memo', ...body });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({ path, message: 'Choose a person by their user id.' }),
    ]);
  });

  it('accepts a user id in either case', () => {
    const parsed = WorkflowWriteSpecSchema.safeParse({
      documentType: 'test_memo',
      steps: [{ id: 'u', kind: 'user', user: person.toUpperCase(), reason: 'Named' }],
    });
    expect(parsed.success).toBe(true);
  });
});
