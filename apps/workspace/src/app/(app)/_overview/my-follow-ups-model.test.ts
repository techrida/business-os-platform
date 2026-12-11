// Unit C05: the Overview "My follow-ups" card counts only the caller's own planned follow-ups.
import type { ActivityDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { addDays, followUpCounts } from './my-follow-ups-model';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const item = (over: {
  dueAt: string | null;
  assigneeUserId?: string | null;
  planned?: boolean;
}): ActivityDto =>
  ({
    id: '66666666-6666-4666-8666-666666666666',
    kind: 'call',
    subject: 'Follow up',
    body: null,
    leadId: null,
    opportunityId: null,
    customerId: null,
    contactId: null,
    quotationId: null,
    dueAt: over.dueAt,
    assigneeUserId: over.assigneeUserId === undefined ? ME : over.assigneeUserId,
    completedAt: null,
    cancelledAt: null,
    planned: over.planned ?? true,
    createdByUserId: ME,
    createdByName: null,
    occurredAt: '2026-11-18T05:45:00.000Z',
    version: 1,
  }) as unknown as ActivityDto;

describe('followUpCounts', () => {
  it('counts the caller’s planned follow-ups by due day', () => {
    const now = new Date('2026-12-05T06:00:00Z');
    const counts = followUpCounts(
      [
        item({ dueAt: '2026-12-04T06:00:00Z' }),
        item({ dueAt: '2026-12-05T05:00:00Z' }),
        item({ dueAt: '2026-12-05T10:00:00Z' }),
        item({ dueAt: '2026-12-09T06:00:00Z' }),
        item({ dueAt: '2026-12-13T06:00:00Z' }),
        item({ dueAt: '2026-12-05T05:00:00Z', assigneeUserId: OTHER }),
        item({ dueAt: '2026-12-05T05:00:00Z', planned: false }),
      ],
      ME,
      now,
    );
    expect(counts).toEqual({ overdue: 2, dueToday: 1, next7: 1 });
  });

  it('adds calendar days across a month end', () => {
    expect(addDays('2026-12-29', 7)).toBe('2027-01-05');
  });
});
