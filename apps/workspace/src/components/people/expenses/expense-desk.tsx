'use client';

import type {
  AdvanceOutstandingDto,
  ExpenseClaimListItemDto,
  ExpenseHandoffDto,
  TravelAdvanceDto,
} from '@bos/contracts';

import { EXPENSE_CLAIM_STATUSES } from '@bos/contracts';
import { Select } from '@/components/ui/select';
import { TabNav } from '@/components/ui/tab-nav';
import Link from 'next/link';
import {
  EXPENSE_CLAIM_STATUS_LABELS,
  EXPENSE_HANDOFF_STATUS_LABELS,
} from '@/components/people/labels/expenses';

import { ClaimList } from './claim-list';
import { HandoffList } from './handoff-list';
import { AdvanceAging } from './advance-aging';
import { AdvanceList } from './advance-list';
import styles from './expenses.module.css';

export type ExpenseDeskView = 'claims' | 'handoffs' | 'advances' | 'aging';

export interface ExpenseDeskProps {
  view: ExpenseDeskView;
  status: string | null;
  claims: readonly ExpenseClaimListItemDto[] | null;
  handoffs: readonly ExpenseHandoffDto[] | null;
  advances?: readonly TravelAdvanceDto[] | null;
  aging?: AdvanceOutstandingDto | null;
  overdue?: boolean;
}

export function ExpenseDesk({
  view,
  status,
  claims,
  handoffs,
  advances = null,
  aging = null,
  overdue = false,
}: ExpenseDeskProps): React.JSX.Element {
  const activeHref = `/expenses/all?view=${view}`;
  const statuses =
    view === 'claims'
      ? EXPENSE_CLAIM_STATUSES
      : view === 'handoffs'
        ? ['open', 'picked', 'done', 'cancelled']
        : [];
  const labels = view === 'claims' ? EXPENSE_CLAIM_STATUS_LABELS : EXPENSE_HANDOFF_STATUS_LABELS;

  return (
    <div className={styles.desk}>
      <TabNav
        label="Expense views"
        sticky={false}
        activeHref={activeHref}
        items={[
          { href: '/expenses/all?view=claims', label: 'Claims' },
          { href: '/expenses/all?view=handoffs', label: 'Payment handoffs' },
          { href: '/expenses/all?view=advances', label: 'Advances' },
          { href: '/expenses/all?view=aging', label: 'Aging' },
        ]}
      />
      {view === 'claims' || view === 'handoffs' ? (
        <form className={styles.deskFilters} method="get" action="/expenses/all" noValidate>
          <input type="hidden" name="view" value={view} />
          <label className={styles.deskStatus} htmlFor="expense-status">
            <span>Status</span>
            <Select
              id="expense-status"
              name="status"
              defaultValue={status ?? ''}
              onChange={(event) => event.currentTarget.form?.requestSubmit()}
            >
              <option value="">All</option>
              {statuses.map((value) => (
                <option value={value} key={value}>
                  {labels[value as keyof typeof labels]}
                </option>
              ))}
            </Select>
          </label>
        </form>
      ) : null}
      {view === 'claims' ? (
        <ClaimList claims={claims ?? []} canCreate={false} showEmployee />
      ) : null}
      {view === 'handoffs' ? <HandoffList handoffs={handoffs ?? []} /> : null}
      {view === 'advances' ? (
        <>
          <p>
            <Link
              href={
                overdue ? '/expenses/all?view=advances' : '/expenses/all?view=advances&overdue=true'
              }
            >
              {overdue ? 'Show all advances' : 'Overdue only'}
            </Link>
          </p>
          <AdvanceList advances={advances ?? []} showEmployee />
        </>
      ) : null}
      {view === 'aging' && aging ? <AdvanceAging report={aging} /> : null}
    </div>
  );
}
