import type { Metadata } from 'next';

import { ReviewList } from '@/components/people/performance/review-list';
import { HubLayout } from '@/components/ui/hub-layout';
import { listPerformanceReviews } from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

export const metadata: Metadata = { title: 'My record · Business OS' };

export default async function MyReviewsPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/me/reviews');
  const can = await getPermissionCheck(session);
  const { items } = await listPerformanceReviews(session, {
    view: 'mine',
    status: ['released', 'acknowledged', 'finalised'],
    limit: 50,
  });
  return (
    <HubLayout entryId="people.my-record" title="My record" activeHref="/me/reviews" can={can}>
      <ReviewList
        items={items}
        caption="My released reviews"
        emptyTitle="No released reviews yet"
        emptyText="A review shows here once HR releases it."
      />
    </HubLayout>
  );
}
