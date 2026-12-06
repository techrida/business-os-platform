// The eligible snapshot (X-W04, US-127): the names eligible per step at submit, and how each was eligible.
import { describe, expect, it } from 'vitest';

import { ApprovalRequestDtoSchema, EligibleSnapshotSchema } from './approvals.js';

describe('EligibleSnapshotSchema', () => {
  it('E1 the eligible snapshot accepts the four ways and refuses another', () => {
    const snapshot = {
      steps: [
        {
          seq: 1,
          eligible: [
            { userId: 'u1', name: 'Mina', via: 'role' },
            { userId: 'u2', name: 'Ravi', via: 'delegation' },
          ],
        },
      ],
      capturedAt: '2026-11-08T04:00:00.000Z',
    };
    expect(EligibleSnapshotSchema.safeParse(snapshot).success).toBe(true);
    for (const via of ['group', 'user']) {
      const other = {
        ...snapshot,
        steps: [{ seq: 1, eligible: [{ userId: 'u1', name: 'Mina', via }] }],
      };
      expect(EligibleSnapshotSchema.safeParse(other).success).toBe(true);
    }

    const wrong = {
      ...snapshot,
      steps: [{ seq: 1, eligible: [{ userId: 'u1', name: 'Mina', via: 'department_head' }] }],
    };
    expect(EligibleSnapshotSchema.safeParse(wrong).success).toBe(false);

    expect(ApprovalRequestDtoSchema.shape.eligibleSnapshot.safeParse(undefined).success).toBe(true);
    expect(ApprovalRequestDtoSchema.shape.eligibleSnapshot.safeParse(null).success).toBe(true);
  });
});
