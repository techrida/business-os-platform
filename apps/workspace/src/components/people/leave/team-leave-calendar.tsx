import { BS_MONTH_NAMES_EN } from '@bos/locale';
import type { LeaveTeamCalendarDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { MonthGrid, type MonthGridDay } from '@/components/ui/month-grid';
import { Table, Td, Th } from '@/components/ui/table';

import { parseBsMonthKey } from './team-leave-month';

export interface TeamLeaveCalendarProps {
  data: LeaveTeamCalendarDto;
  prevHref?: string;
  nextHref?: string;
}

/** Words for the four statuses the calendar shows. */
export const TEAM_LEAVE_STATUS_TEXT: Readonly<
  Record<'submitted' | 'manager_approved' | 'approved' | 'cancel_requested', string>
> = {
  submitted: 'Waiting for approval',
  manager_approved: 'Manager approved',
  approved: 'Approved',
  cancel_requested: 'Cancellation asked',
};

export const CONFLICT_MARKER = 'Overlaps project work';

export function TeamLeaveCalendar({
  data,
  prevHref,
  nextHref,
}: TeamLeaveCalendarProps): React.JSX.Element {
  const parsedMonth = parseBsMonthKey(data.month);
  if (parsedMonth === null) throw new Error('The API returned an invalid team leave month');
  const { bsYear, bsMonth } = parsedMonth;

  const days: MonthGridDay[] = data.days.map((day) => {
    const badges = data.rows.flatMap((row) =>
      row.entries
        .filter((entry) => entry.startDate <= day.date && day.date <= entry.endDate)
        .map((entry) => ({
          key: `${entry.requestId}:${day.date}`,
          label: `${row.employee.displayName}: ${entry.label}`,
          tone:
            entry.conflicts.length > 0
              ? ('warning' as const)
              : entry.status === 'approved'
                ? ('success' as const)
                : ('pending' as const),
          href: `/leave/${entry.requestId}`,
        })),
    );
    const result: MonthGridDay = {
      date: day.date,
      kind: day.kind === 'half_day' ? 'workday' : day.kind,
    };
    const note = day.holidayName ?? (day.kind === 'half_day' ? 'Half day' : undefined);
    if (note !== undefined) result.note = note;
    if (badges.length > 0) result.badges = badges;
    return result;
  });

  return (
    <>
      <MonthGrid
        label={`Team leave, ${BS_MONTH_NAMES_EN[bsMonth - 1]} ${bsYear}`}
        bsYear={bsYear}
        bsMonth={bsMonth}
        days={days}
        {...(prevHref === undefined ? {} : { prevHref })}
        {...(nextHref === undefined ? {} : { nextHref })}
      />
      {data.rows.length === 0 ? (
        <EmptyState title="No direct reports" icon="inbox">
          People who report to you appear here.
        </EmptyState>
      ) : (
        <Table caption="Leave of your team this month">
          <thead>
            <tr>
              <Th>Employee</Th>
              <Th>Leave this month</Th>
              <Th>Warnings</Th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => {
              const conflictingEntries = row.entries.filter((entry) => entry.conflicts.length > 0);
              return (
                <tr key={row.employee.id}>
                  <Td>
                    <div>{row.employee.displayName}</div>
                    <small style={{ color: 'var(--text-secondary)' }}>
                      {row.employee.employeeNo}
                    </small>
                  </Td>
                  <Td>
                    {row.entries.length === 0 ? (
                      'No leave this month'
                    ) : (
                      <div style={{ display: 'grid', gap: 8 }}>
                        {row.entries.map((entry) => (
                          <div key={entry.requestId}>
                            <div>{`${entry.label}, ${entry.startDate} to ${entry.endDate}`}</div>
                            <Badge tone={entry.status === 'approved' ? 'success' : 'neutral'}>
                              {TEAM_LEAVE_STATUS_TEXT[
                                entry.status as keyof typeof TEAM_LEAVE_STATUS_TEXT
                              ] ?? entry.status}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </Td>
                  <Td>
                    {conflictingEntries.length === 0 ? null : (
                      <div style={{ display: 'grid', gap: 8 }}>
                        {conflictingEntries.map((entry) => (
                          <div key={entry.requestId}>
                            <Badge tone="warning">{CONFLICT_MARKER}</Badge>
                            <ul>
                              {entry.conflicts.map((conflict, index) => (
                                <li key={`${conflict.kind}:${conflict.date ?? ''}:${index}`}>
                                  {conflict.detail}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </>
  );
}
