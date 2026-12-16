import type { AttendanceDayDto } from '@bos/contracts';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

import { ATTENDANCE_DAY_STATUS_LABELS } from '../labels/attendance-days';
import { badgeTone, dayHref, timeOrDash } from './attendance-views';

export interface TeamAttendanceTableProps {
  days: readonly AttendanceDayDto[];
  date: string;
}

export function TeamAttendanceTable({ days, date }: TeamAttendanceTableProps): React.JSX.Element {
  if (days.length === 0) {
    return (
      <EmptyState title="No attendance recorded yet">
        Days appear after punches are imported or people check in.
      </EmptyState>
    );
  }

  const sorted = [...days].sort((a, b) =>
    a.employee.displayName.localeCompare(b.employee.displayName),
  );
  return (
    <Table caption={`Team attendance on ${date}`} minWidth={560}>
      <thead>
        <tr>
          <Th>Employee</Th>
          <Th>Status</Th>
          <Th>In</Th>
          <Th>Out</Th>
          <Th align="end">Late (min)</Th>
          <Th align="end">Early (min)</Th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((day) => (
          <tr key={day.id}>
            <Td>
              <Link href={dayHref(day.employeeId, day.workDate, 'team')}>
                {day.employee.displayName}
              </Link>
            </Td>
            <Td>
              <Badge tone={badgeTone(day.status)}>{ATTENDANCE_DAY_STATUS_LABELS[day.status]}</Badge>
            </Td>
            <Td>{timeOrDash(day.firstIn)}</Td>
            <Td>{timeOrDash(day.lastOut)}</Td>
            <Td align="end">{day.lateMinutes}</Td>
            <Td align="end">{day.earlyMinutes}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
