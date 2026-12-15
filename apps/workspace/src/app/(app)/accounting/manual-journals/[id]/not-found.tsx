import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page } from '@/components/ui/page';

export default function ManualJournalNotFound() {
  return (
    <Page width="narrow">
      <Breadcrumb
        items={[
          { label: 'Manual journals', href: '/accounting/manual-journals' },
          { label: 'Not found' },
        ]}
      />
      <EmptyState
        title="We could not find this manual journal."
        icon="search"
        action={<LinkButton href="/accounting/manual-journals">Back to manual journals</LinkButton>}
      >
        The link may be old, or this journal may belong to another entity.
      </EmptyState>
    </Page>
  );
}
