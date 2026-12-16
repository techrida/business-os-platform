import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page } from '@/components/ui/page';

/** A review id that does not exist, belongs to someone the caller cannot see, or is not an id at all. */
export default function PerformanceReviewNotFound() {
  return (
    <Page width="narrow">
      <Breadcrumb
        items={[{ label: 'Performance', href: '/performance' }, { label: 'Not found' }]}
      />
      <EmptyState
        title="This review does not exist or you cannot see it."
        icon="search"
        action={<LinkButton href="/performance">Back to performance</LinkButton>}
      />
    </Page>
  );
}
