import type { ExpenseHandoffDto, ExpenseHandoffStatus } from '@bos/contracts';
import Link from 'next/link';

import {
  EXPENSE_HANDOFF_KIND_LABELS,
  EXPENSE_HANDOFF_STATUS_LABELS,
  nprText,
} from '@/components/people/labels/expenses';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

export interface HandoffListProps {
  handoffs: readonly ExpenseHandoffDto[];
}

const STATUS_TONES: Readonly<
  Record<ExpenseHandoffStatus, 'neutral' | 'info' | 'warning' | 'success'>
> = {
  open: 'warning',
  picked: 'info',
  done: 'success',
  cancelled: 'neutral',
};

export function HandoffList({ handoffs }: HandoffListProps): React.JSX.Element {
  if (handoffs.length === 0) {
    return (
      <EmptyState title="No payment handoffs" headingLevel={2}>
        Approved claims appear here until Finance pays them.
      </EmptyState>
    );
  }

  return (
    <Table caption="Payment handoffs" minWidth={640}>
      <thead>
        <tr>
          <Th>Kind</Th>
          <Th>Employee</Th>
          <Th>Source</Th>
          <Th align="end">Amount (NPR)</Th>
          <Th>Status</Th>
          <Th>Picked by</Th>
        </tr>
      </thead>
      <tbody>
        {handoffs.map((handoff) => (
          <tr key={handoff.id}>
            <Td>{EXPENSE_HANDOFF_KIND_LABELS[handoff.kind]}</Td>
            <Td>{handoff.employee.displayName}</Td>
            <Td>
              {handoff.sourceType === 'expense_claim' ? (
                <Link href={`/expenses/claims/${handoff.sourceId}`}>{handoff.sourceNumber}</Link>
              ) : (
                handoff.sourceNumber || '—'
              )}
            </Td>
            <Td align="end">{nprText(handoff.amountNpr)}</Td>
            <Td>
              <Badge tone={STATUS_TONES[handoff.status]}>
                {EXPENSE_HANDOFF_STATUS_LABELS[handoff.status]}
              </Badge>
              {handoff.reopenCount > 0 ? ` · reopened ${handoff.reopenCount}×` : null}
            </Td>
            <Td>{handoff.financeRefId === null ? '—' : 'Finance'}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
