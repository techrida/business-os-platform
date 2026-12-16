import { ATTENDANCE_DAY_STATUSES } from '@bos/contracts';
import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

import {
  ATTENDANCE_DAY_STATUS_LABELS,
  ATTENDANCE_DAY_STATUS_SHORT,
  ATTENDANCE_DAY_STATUS_TONES,
} from '../labels/attendance-days';
import { dayHref, type RegisterGrid } from './attendance-views';
import styles from './attendance-admin.module.css';

export interface AttendanceRegisterProps {
  grid: RegisterGrid;
  monthLabel: string;
}

export function AttendanceRegister({ grid, monthLabel }: AttendanceRegisterProps): React.JSX.Element {
  if (grid.employees.length === 0) {
    return <EmptyState title="No attendance recorded yet" />;
  }

  const legend = ATTENDANCE_DAY_STATUSES.map(
    (status) => `${ATTENDANCE_DAY_STATUS_SHORT[status]} ${ATTENDANCE_DAY_STATUS_LABELS[status]}`,
  ).join(' · ');
  return (
    <>
      <Table
        caption={`Attendance register, ${monthLabel}`}
        minWidth={200 + 44 * grid.dates.length}
      >
        <thead>
          <tr>
            <Th>Employee</Th>
            {grid.dates.map((date, index) => (
              <Th key={date} align="end">
                <abbr title={date}>{index + 1}</abbr>
              </Th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.employees.map((employee) => (
            <tr key={employee.id}>
              <Td>
                <strong>{employee.displayName}</strong>
                <br />
                <span className={styles.muted}>{employee.employeeNo}</span>
              </Td>
              {grid.dates.map((date) => {
                const day = grid.cells.get(`${employee.id}|${date}`);
                return (
                  <Td key={date} align="end">
                    {day ? (
                      <Link
                        href={dayHref(employee.id, date, 'admin')}
                        aria-label={`${employee.displayName}, ${date}: ${ATTENDANCE_DAY_STATUS_LABELS[day.status]}`}
                        data-tone={ATTENDANCE_DAY_STATUS_TONES[day.status]}
                      >
                        {ATTENDANCE_DAY_STATUS_SHORT[day.status]}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </Td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </Table>
      <p className={styles.muted}>{legend}</p>
    </>
  );
}
