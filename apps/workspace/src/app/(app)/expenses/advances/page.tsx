import type { Metadata } from 'next';

import { AdvanceList } from '@/components/people/expenses/advance-list';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { LinkButton } from '@/components/ui/button';
import { listTravelAdvances } from '@/lib/api-expenses';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { section } from '../../settings/section';
import { SectionError } from '../../settings/ui';

export const metadata: Metadata = { title: 'Advances · Business OS' };

export default async function AdvancesPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/expenses/advances');
  const [viewer, grants, advances] = await Promise.all([
    loadPeopleViewer(session),
    getGrants(session),
    section('view your travel advances', () =>
      listTravelAdvances(session, { view: 'mine', limit: 100 }),
    ),
  ]);
  const canCreate = hasGrant(grants, 'expense.claim');
  const newAdvance = canCreate ? (
    <LinkButton href="/expenses/advances/new">Request advance</LinkButton>
  ) : undefined;
  return (
    <PeopleHubLayout
      hub="expenses"
      title="Expenses"
      activeHref="/expenses/advances"
      viewer={viewer}
      actions={newAdvance}
    >
      {advances.ok ? (
        <AdvanceList advances={advances.data.items} showEmployee={false} emptyAction={newAdvance} />
      ) : (
        <SectionError message={advances.message} />
      )}
    </PeopleHubLayout>
  );
}
