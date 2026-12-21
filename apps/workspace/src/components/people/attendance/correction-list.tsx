import type { AttendanceCorrectionDto } from '@bos/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

import {
  ATTENDANCE_CORRECTION_KIND_LABELS,
  ATTENDANCE_CORRECTION_STATUS_LABELS,
  ATTENDANCE_CORRECTION_STATUS_TONES,
} from '../labels/attendance-periods';
import { kathmanduTimeText } from './correction-times';

export interface CorrectionListProps {
  corrections: readonly AttendanceCorrectionDto[];
  showEmployee: boolean;
  emptyAction?: ReactNode;
}

export function CorrectionList({
  corrections,
  showEmployee,
  emptyAction,
}: CorrectionListProps): React.JSX.Element {
  if (corrections.length === 0) {
    return <EmptyState title="No corrections yet" action={emptyAction} />;
  }
  return (
    <Table caption="Attendance corrections" minWidth={560}>
      <thead>
        <tr>
          <Th>Number</Th>
          {showEmployee ? <Th>Employee</Th> : null}
          <Th>Day</Th>
          <Th>Kind</Th>
          <Th>Check-in</Th>
          <Th>Check-out</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {corrections.map((correction) => (
          <tr key={correction.id}>
            <Td>
              <Link href={`/attendance/corrections/${correction.id}`}>{correction.number}</Link>
            </Td>
            {showEmployee ? <Td>{correction.employee.displayName}</Td> : null}
            <Td>{correction.workDate}</Td>
            <Td>{ATTENDANCE_CORRECTION_KIND_LABELS[correction.kind]}</Td>
            <Td>{kathmanduTimeText(correction.requestedIn)}</Td>
            <Td>{kathmanduTimeText(correction.requestedOut)}</Td>
            <Td>
              <Badge tone={ATTENDANCE_CORRECTION_STATUS_TONES[correction.status]}>
                {ATTENDANCE_CORRECTION_STATUS_LABELS[correction.status]}
              </Badge>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
