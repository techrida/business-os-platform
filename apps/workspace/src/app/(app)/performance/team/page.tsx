import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { ReviewList } from '@/components/people/performance/review-list';
import { listPerformanceReviews } from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { peopleHubTabs } from '@/lib/people-hubs';

export const metadata: Metadata = { title: 'Team reviews · Business OS' };

export default async function PerformanceTeamPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/performance/team');
  const viewer = await loadPeopleViewer(session);
  if (!peopleHubTabs('performance', viewer).some((tab) => tab.href === '/performance/team')) {
    notFound();
  }
  const { items } = await listPerformanceReviews(session, { view: 'team', limit: 100 });
  return (
    <PeopleHubLayout
      hub="performance"
      title="Performance"
      activeHref="/performance/team"
      viewer={viewer}
    >
      <ReviewList
        items={items}
        caption="Team reviews"
        linkQuery="?from=team"
        emptyTitle="No team reviews yet"
      />
    </PeopleHubLayout>
  );
}
