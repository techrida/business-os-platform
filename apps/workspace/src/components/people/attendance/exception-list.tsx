import type { AttendanceExceptionDto } from '@bos/contracts';
import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

import { ATTENDANCE_EXCEPTION_KIND_LABELS } from '../labels/attendance-days';

export interface ExceptionListProps {
  exceptions: readonly AttendanceExceptionDto[];
}

export function ExceptionList({ exceptions }: ExceptionListProps): React.JSX.Element {
  const count = exceptions.length;
  return (
    <>
      <p>{`${count} ${count === 1 ? 'exception' : 'exceptions'}`}</p>
      {count === 0 ? (
        <EmptyState title="No exceptions this month" />
      ) : (
        <Table caption="Attendance exceptions" minWidth={640}>
          <thead>
            <tr>
              <Th>Kind</Th>
              <Th>Employee</Th>
              <Th>Day</Th>
              <Th>Detail</Th>
              <Th>
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {exceptions.map((exception, index) => (
              <tr key={`${exception.kind}-${exception.workDate ?? 'unknown'}-${index}`}>
                <Td>{ATTENDANCE_EXCEPTION_KIND_LABELS[exception.kind]}</Td>
                <Td>{exception.employee?.displayName ?? 'Not mapped'}</Td>
                <Td>{exception.workDate ?? '—'}</Td>
                <Td>{exception.detail}</Td>
                <Td>
                  <Link href={exception.link}>Open</Link>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
