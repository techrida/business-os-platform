import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { getPeopleGaps } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { GapsList } from '../_components/gaps-list';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Employees · Business OS' };
export default async function GapsPage() {
  const session = await requireStaffSession('/people/gaps');
  const viewer = await loadPeopleViewer(session);
  if (!viewer.grants.has('people.structure.manage')) notFound();
  let gaps;
  try {
    gaps = await getPeopleGaps(session);
  } catch {
    gaps = null;
  }
  if (!gaps)
    return (
      <PeopleHubLayout hub="employees" title="Employees" activeHref="/people/gaps" viewer={viewer}>
        <Alert tone="error" title="The gaps did not load">
          Try again later.
        </Alert>
      </PeopleHubLayout>
    );
  return (
    <PeopleHubLayout hub="employees" title="Employees" activeHref="/people/gaps" viewer={viewer}>
      <Panel title="Gaps">
        <GapsList gaps={gaps.gaps} />
      </Panel>
    </PeopleHubLayout>
  );
}
