import type { ApprovalRequestDto, ApprovalStepDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { waitingOn } from './approval-waiting';

const BEN = '22222222-2222-4222-8222-222222222222';
const STRANGER = '33333333-3333-4333-8333-333333333333';

function step(over: Partial<ApprovalStepDto>): ApprovalStepDto {
  return {
    seq: 1,
    kind: 'role',
    roleKey: null,
    groupId: null,
    userId: null,
    reason: 'A step',
    status: 'waiting',
    activatedAt: null,
    decidedBy: null,
    decidedOnBehalfOf: null,
    ...over,
  };
}

const people: ApprovalRequestDto['people'] = [{ userId: BEN, name: 'Ben Signwell' }];

describe('waitingOn names the one active step', () => {
  it.each<[string, ApprovalStepDto[], ApprovalRequestDto['people'], string]>([
    [
      'one active role step without assignee',
      [
        step({ seq: 1, kind: 'role', roleKey: 'accountant', status: 'active' }),
        step({ seq: 2, kind: 'user', userId: BEN }),
      ],
      people,
      ': step 1 of 2, an eligible approver with the accountant role',
    ],
    [
      'active user step for a named person',
      [
        step({ seq: 1, kind: 'role', roleKey: 'accountant', status: 'approved' }),
        step({ seq: 2, kind: 'user', userId: BEN, status: 'active' }),
      ],
      people,
      ': step 2 of 2, Ben Signwell',
    ],
    [
      'active step whose assignee the read did not name',
      [
        step({
          seq: 1,
          kind: 'role',
          roleKey: 'accountant',
          status: 'active',
          assigneeUserId: STRANGER,
        }),
      ],
      people,
      ': step 1 of 1, Approver name unavailable',
    ],
    ['no active step', [step({ seq: 1, status: 'approved' })], people, ''],
    [
      'two active steps',
      [step({ seq: 1, status: 'active' }), step({ seq: 2, status: 'active' })],
      people,
      '',
    ],
  ])('%s', (_name, steps, names, expected) => {
    expect(waitingOn(steps, names)).toBe(expected);
  });
});
