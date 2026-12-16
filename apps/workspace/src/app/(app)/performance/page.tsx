import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { ReviewList } from '@/components/people/performance/review-list';
import { Panel } from '@/components/ui/panel';
import { listPerformanceReviews } from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

export const metadata: Metadata = { title: 'Performance · Business OS' };

export default async function PerformancePage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/performance');
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'performance.read')) notFound();
  const [mine, feedback] = await Promise.all([
    listPerformanceReviews(session, { view: 'mine', limit: 50 }),
    listPerformanceReviews(session, { view: 'feedback', limit: 50 }),
  ]);
  return (
    <PeopleHubLayout
      hub="performance"
      title="Performance"
      activeHref="/performance"
      viewer={viewer}
    >
      <Panel title="My reviews">
        <ReviewList
          items={mine.items}
          caption="My reviews"
          emptyTitle="No reviews yet"
          emptyText="Your reviews appear here when HR opens a review cycle."
        />
      </Panel>
      {feedback.items.length > 0 ? (
        <Panel title="Feedback requested from you">
          <ReviewList
            items={feedback.items}
            caption="Feedback requested from you"
            emptyTitle=""
          />
        </Panel>
      ) : null}
    </PeopleHubLayout>
  );
}
