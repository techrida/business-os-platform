import type { ReactNode } from 'react';
import type { TravelAdvanceDto } from '@bos/contracts';
import Link from 'next/link';

import {
  TRAVEL_ADVANCE_STATUS_LABELS,
  TRAVEL_ADVANCE_STATUS_TONES,
} from '@/components/people/labels/expenses-advances';
import { nprText } from '@/components/people/labels/expenses';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

export function AdvanceList({
  advances,
  showEmployee,
  emptyAction,
}: {
  advances: readonly TravelAdvanceDto[];
  showEmployee: boolean;
  emptyAction?: ReactNode;
}): React.JSX.Element {
  if (advances.length === 0)
    return (
      <EmptyState title="No travel advances yet" action={emptyAction}>
        Request an advance before your trip, then settle it with a claim or refund.
      </EmptyState>
    );
  return (
    <Table caption="Travel advances" minWidth={showEmployee ? 980 : 840}>
      <thead>
        <tr>
          <Th>Number</Th>
          {showEmployee ? <Th>Employee</Th> : null}
          <Th>Trip</Th>
          <Th align="end">Amount</Th>
          <Th align="end">Outstanding</Th>
          <Th>Settle by</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {advances.map((advance) => (
          <tr key={advance.id}>
            <Td>
              <Link href={`/expenses/advances/${advance.id}`}>{advance.number}</Link>
            </Td>
            {showEmployee ? <Td>{advance.employee.displayName}</Td> : null}
            <Td>{`${advance.destination}, ${advance.tripStart} to ${advance.tripEnd}`}</Td>
            <Td align="end">{nprText(advance.amountNpr)}</Td>
            <Td align="end">{nprText(advance.outstandingNpr)}</Td>
            <Td>{advance.settlementDueDate ?? '-'}</Td>
            <Td>
              <Badge tone={TRAVEL_ADVANCE_STATUS_TONES[advance.status]}>
                {TRAVEL_ADVANCE_STATUS_LABELS[advance.status]}
              </Badge>
              {advance.overdue ? <Badge tone="error">Overdue</Badge> : null}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
