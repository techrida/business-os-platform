import type { LeaveTeamCalendarDto } from '@bos/contracts';
import { bsMonthRange } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TeamLeaveCalendar } from './team-leave-calendar';

const id = (tail: string) => `00000000-0000-4000-8000-0000000000${tail}`;
const dateAfter = (date: string, days: number): string => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const { start, end } = bsMonthRange(2083, 8);
const dayTwo = dateAfter(start, 1);

const data: LeaveTeamCalendarDto = {
  month: '2083-08',
  from: start,
  to: end,
  days: [start, dayTwo, dateAfter(start, 2)].map((date, index) => ({
    date,
    bs: `2083-0${index + 1}`,
    kind: 'workday',
    holidayName: null,
    published: true,
  })),
  rows: [
    {
      employee: {
        id: id('01'),
        employeeNo: 'EMP-01',
        displayName: 'Anita Break',
        userId: id('11'),
      },
      entries: [
        {
          requestId: id('21'),
          startDate: start,
          endDate: dayTwo,
          status: 'approved',
          label: 'Leave',
          conflicts: [
            {
              kind: 'work_item_due',
              projectId: id('31'),
              projectName: 'Pump house',
              date: dayTwo,
              detail: `Commission pump is due on ${dayTwo}`,
            },
          ],
        },
      ],
    },
    {
      employee: {
        id: id('02'),
        employeeNo: 'EMP-02',
        displayName: 'Tim Sheet',
        userId: id('12'),
      },
      entries: [],
    },
  ],
};

const render = (value: LeaveTeamCalendarDto = data) =>
  renderToStaticMarkup(<TeamLeaveCalendar data={value} />);
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

describe('TeamLeaveCalendar (G1)', () => {
  it('shows month badges, masked labels, conflict details, statuses, and empty rows', () => {
    const html = render();
    const text = visible(html);
    expect(html).toContain('Anita Break: Leave');
    expect(html).toContain('Overlaps project work');
    expect(text).toContain(`Commission pump is due on ${dayTwo}`);
    expect(text).toContain('No leave this month');
    expect(text).toContain('Approved');
    expect(html).not.toMatch(/<input[^>]*type="date"/i);

    const empty = render({ ...data, rows: [] });
    expect(visible(empty)).toContain('No direct reports');
    expect(visible(empty)).toContain('People who report to you appear here.');
  });
});
