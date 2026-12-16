import type { ExpenseClaimListItemDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import Link from 'next/link';

import {
  EXPENSE_CLAIM_STATUS_LABELS,
  EXPENSE_CLAIM_STATUS_TONES,
  nprText,
} from '@/components/people/labels/expenses';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';

import styles from './expenses.module.css';

export interface ClaimListProps {
  claims: readonly ExpenseClaimListItemDto[];
  canCreate: boolean;
  showEmployee?: boolean;
}

/** The caller's own claims: number, date, purpose, NPR total and status; an empty state with `New claim`. */
export function ClaimList({ claims, canCreate, showEmployee = false }: ClaimListProps) {
  if (claims.length === 0) {
    return (
      <EmptyState
        title="No expense claims yet"
        headingLevel={2}
        action={
          canCreate ? <LinkButton href="/expenses/claims/new">New claim</LinkButton> : undefined
        }
      />
    );
  }
  return (
    <Table caption="My expense claims" minWidth={640}>
      <thead>
        <tr>
          <Th>Number</Th>
          {showEmployee ? <Th>Employee</Th> : null}
          <Th>Date</Th>
          <Th>Purpose</Th>
          <Th align="end">Total (NPR)</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {claims.map((claim) => (
          <tr key={claim.id}>
            <Th scope="row">
              <Link href={`/expenses/claims/${claim.id}`}>{claim.number}</Link>
            </Th>
            {showEmployee ? <Td>{claim.employee.displayName}</Td> : null}
            <Td>
              {claim.submittedAt
                ? kathmanduDateString(new Date(claim.submittedAt))
                : 'Not submitted'}
            </Td>
            <Td>
              <span className={styles.purpose}>{claim.purpose}</span>
            </Td>
            <Td align="end">{nprText(claim.totalNpr)}</Td>
            <Td>
              <Badge tone={EXPENSE_CLAIM_STATUS_TONES[claim.status]}>
                {EXPENSE_CLAIM_STATUS_LABELS[claim.status]}
              </Badge>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
