import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ClaimList } from '@/components/people/expenses/claim-list';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { listExpenseClaims } from '@/lib/api-expenses';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';

export const metadata: Metadata = { title: 'Team expenses · Business OS' };

export default async function TeamExpensesPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/expenses/team');
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'expense.read') || viewer.directReportCount === 0) notFound();
  const claims = await section('view your team’s expense claims', () =>
    listExpenseClaims(session, { view: 'team', limit: 100 }),
  );

  return (
    <PeopleHubLayout hub="expenses" title="Expenses" activeHref="/expenses/team" viewer={viewer}>
      {claims.ok ? (
        <ClaimList claims={claims.data.items} canCreate={false} showEmployee />
      ) : (
        <SectionError message={claims.message} />
      )}
    </PeopleHubLayout>
  );
}
