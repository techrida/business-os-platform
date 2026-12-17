import type { ActivityDto } from '@bos/contracts';
import { expect, it } from 'vitest';
import { addDays, followUpCounts } from './my-follow-ups-model';
const activity = (dueAt: string | null, assigneeUserId = 'me', planned = true) =>
  ({ dueAt, assigneeUserId, planned }) as ActivityDto;
it("counts the caller's planned follow-ups by due day", () => {
  expect(
    followUpCounts(
      [
        activity('2026-12-04T10:00:00Z'),
        activity('2026-12-05T05:00:00Z'),
        activity('2026-12-05T10:00:00Z'),
        activity('2026-12-09T10:00:00Z'),
        activity('2026-12-13T10:00:00Z'),
        activity('2026-12-05T10:00:00Z', 'other'),
        activity('2026-12-05T05:00:00Z', 'me', false),
        activity(null),
      ],
      'me',
      new Date('2026-12-05T06:00:00Z'),
    ),
  ).toEqual({ overdue: 2, dueToday: 1, next7: 1 });
});
it('adds calendar days across a month end', () => {
  expect(addDays('2026-12-29', 7)).toBe('2027-01-05');
});
it('uses Kathmandu day boundaries and includes the seventh day only', () => {
  expect(
    followUpCounts(
      [
        activity('2026-12-05T18:30:00Z'),
        activity('2026-12-12T18:14:59Z'),
        activity('2026-12-12T18:15:00Z'),
        activity('2026-12-13T18:15:00Z'),
      ],
      'me',
      new Date('2026-12-05T18:15:00Z'),
    ),
  ).toEqual({ overdue: 0, dueToday: 1, next7: 2 });
});
