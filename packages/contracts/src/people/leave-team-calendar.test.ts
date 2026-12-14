import { describe, expect, it } from 'vitest';

import {
  LeaveTeamCalendarDtoSchema,
  LeaveTeamCalendarQuerySchema,
} from './leave-requests.js';

const employee = '00000000-0000-4000-8000-000000000002';
const request = '00000000-0000-4000-8000-000000000003';
const project = '00000000-0000-4000-8000-000000000004';
const entry = {
  requestId: request,
  startDate: '2026-11-18',
  endDate: '2026-11-19',
  status: 'approved',
  label: 'Annual leave',
  conflicts: [
    {
      kind: 'work_item_due',
      projectId: project,
      projectName: 'Pump house',
      date: '2026-11-18',
      detail: 'Commission pump is due on 2026-11-18',
    },
  ],
};

const calendar = {
  month: '2083-08',
  from: '2026-11-17',
  to: '2026-12-15',
  days: [
    {
      date: '2026-11-17',
      bs: '2083-08-01',
      kind: 'workday',
      holidayName: null,
      published: true,
    },
  ],
  rows: [
    {
      employee: {
        id: employee,
        employeeNo: 'D-001',
        displayName: 'Anita Break',
        userId: employee,
      },
      entries: [entry],
    },
  ],
};

describe('team calendar contracts', () => {
  it('team calendar month key and shape', () => {
    expect(LeaveTeamCalendarQuerySchema.safeParse({ month: '2083-08' }).success).toBe(true);
    expect(LeaveTeamCalendarQuerySchema.safeParse({ month: '2083-13' }).success).toBe(false);
    expect(LeaveTeamCalendarQuerySchema.safeParse({ month: '2083-8' }).success).toBe(false);
    expect(LeaveTeamCalendarQuerySchema.safeParse({ month: '2083-08', x: 1 }).success).toBe(
      false,
    );

    expect(LeaveTeamCalendarDtoSchema.parse(calendar)).toEqual(calendar);
    expect(LeaveTeamCalendarDtoSchema.safeParse({ ...calendar, extra: true }).success).toBe(false);
    expect(
      LeaveTeamCalendarDtoSchema.safeParse({
        ...calendar,
        rows: [{ ...calendar.rows[0], entries: [{ ...entry, extra: true }] }],
      }).success,
    ).toBe(false);
  });
});
