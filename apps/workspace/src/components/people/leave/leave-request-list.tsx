import type { LeaveRequestDto } from '@bos/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Th, Td } from '@/components/ui/table';
import { LEAVE_REQUEST_STATUS_LABELS, daysText } from '../labels/leave';

export function LeaveRequestList({
  requests,
  showEmployee,
  emptyAction,
}: {
  requests: readonly LeaveRequestDto[];
  showEmployee: boolean;
  emptyAction?: ReactNode;
}) {
  if (!requests.length) return <EmptyState title="No leave requests yet" action={emptyAction} />;
  return (
    <Table caption="Leave requests" minWidth={showEmployee ? 680 : 560}>
      <thead>
        <tr>
          <Th>Number</Th>
          {showEmployee ? <Th>Employee</Th> : null}
          <Th>Type</Th>
          <Th>From</Th>
          <Th>To</Th>
          <Th>Days</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {requests.map((r) => (
          <tr key={r.id}>
            <Td>
              <Link href={`/leave/${r.id}`}>{r.number}</Link>
            </Td>
            {showEmployee ? <Td>{r.employee.displayName}</Td> : null}
            <Td>{r.leaveTypeName ?? 'Leave'}</Td>
            <Td>
              {r.startDate}
              {r.startPart === 'full' ? '' : ' (half day)'}
            </Td>
            <Td>
              {r.endDate}
              {r.endPart === 'full' ? '' : ' (half day)'}
            </Td>
            <Td>{daysText(r.daysCounted)}</Td>
            <Td>
              <Badge>{LEAVE_REQUEST_STATUS_LABELS[r.status]}</Badge>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
