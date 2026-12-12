import type { Metadata } from 'next';

import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { ClaimList } from '@/components/people/expenses/claim-list';
import { LinkButton } from '@/components/ui/button';
import { listExpenseClaims } from '@/lib/api-expenses';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { section } from '../settings/section';
import { SectionError } from '../settings/ui';

export const metadata: Metadata = { title: 'Expenses · Business OS' };

export default async function ExpensesPage() {
  const session = await requireStaffSession('/expenses');
  const [viewer, grants, claims] = await Promise.all([
    loadPeopleViewer(session),
    getGrants(session),
    section('view your expense claims', () =>
      listExpenseClaims(session, { view: 'mine', limit: 100 }),
    ),
  ]);
  const canCreate = hasGrant(grants, 'expense.claim');
  return (
    <PeopleHubLayout
      hub="expenses"
      title="Expenses"
      activeHref="/expenses"
      viewer={viewer}
      actions={
        canCreate ? <LinkButton href="/expenses/claims/new">New claim</LinkButton> : undefined
      }
    >
      {claims.ok ? (
        <ClaimList claims={claims.data.items} canCreate={canCreate} />
      ) : (
        <SectionError message={claims.message} />
      )}
    </PeopleHubLayout>
  );
}
