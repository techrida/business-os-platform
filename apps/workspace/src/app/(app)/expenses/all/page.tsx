import {
  EXPENSE_CLAIM_STATUSES,
  EXPENSE_HANDOFF_STATUSES,
  type ExpenseClaimStatus,
  type ExpenseHandoffStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ExpenseDesk, type ExpenseDeskView } from '@/components/people/expenses/expense-desk';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import {
  getAdvanceOutstanding,
  listExpenseClaims,
  listExpenseHandoffs,
  listTravelAdvances,
} from '@/lib/api-expenses';
import { requireStaffSession } from '@/lib/bff';
import { grantScope } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';

export const metadata: Metadata = { title: 'All expenses · Business OS' };

export default async function AllExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; status?: string; overdue?: string }>;
}): Promise<React.JSX.Element> {
  const [query, session] = await Promise.all([searchParams, requireStaffSession('/expenses/all')]);
  const viewer = await loadPeopleViewer(session);
  if (grantScope(viewer.grants, 'expense.read') !== 'all') notFound();

  const view: ExpenseDeskView =
    query.view === 'handoffs'
      ? 'handoffs'
      : query.view === 'advances'
        ? 'advances'
        : query.view === 'aging'
          ? 'aging'
          : 'claims';
  const allowedStatuses = new Set<string>(
    view === 'claims'
      ? EXPENSE_CLAIM_STATUSES
      : view === 'handoffs'
        ? EXPENSE_HANDOFF_STATUSES
        : [],
  );
  const status = query.status && allowedStatuses.has(query.status) ? query.status : null;
  const overdue = view === 'advances' && query.overdue === 'true';

  let content: React.JSX.Element;
  if (view === 'claims') {
    const result = await section('view all expense claims', () =>
      listExpenseClaims(session, {
        view: 'all',
        status: status ? [status as ExpenseClaimStatus] : undefined,
        limit: 200,
      }),
    );
    content = result.ok ? (
      <ExpenseDesk view={view} status={status} claims={result.data.items} handoffs={null} />
    ) : (
      <SectionError message={result.message} />
    );
  } else if (view === 'handoffs') {
    const result = await section('view expense payment handoffs', () =>
      listExpenseHandoffs(session, {
        status: status ? [status as ExpenseHandoffStatus] : undefined,
        limit: 200,
      }),
    );
    content = result.ok ? (
      <ExpenseDesk view={view} status={status} claims={null} handoffs={result.data.items} />
    ) : (
      <SectionError message={result.message} />
    );
  } else if (view === 'advances') {
    const result = await section('view all travel advances', () =>
      listTravelAdvances(session, {
        view: 'all',
        limit: 100,
        ...(overdue ? { overdue: 'true' as const } : {}),
      }),
    );
    content = result.ok ? (
      <ExpenseDesk
        view={view}
        status={null}
        claims={null}
        handoffs={null}
        advances={result.data.items}
        overdue={overdue}
      />
    ) : (
      <SectionError message={result.message} />
    );
  } else {
    const result = await section('view advance outstanding', () => getAdvanceOutstanding(session));
    content = result.ok ? (
      <ExpenseDesk view={view} status={null} claims={null} handoffs={null} aging={result.data} />
    ) : (
      <SectionError message={result.message} />
    );
  }

  return (
    <PeopleHubLayout hub="expenses" title="Expenses" activeHref="/expenses/all" viewer={viewer}>
      {content}
    </PeopleHubLayout>
  );
}
