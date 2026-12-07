import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page } from '@/components/ui/page';

/** A claim id that does not exist, belongs to someone the caller cannot see, or is not an id at all. */
export default function ExpenseClaimNotFound() {
  return (
    <Page width="narrow">
      <Breadcrumb items={[{ label: 'Expenses', href: '/expenses' }, { label: 'Not found' }]} />
      <EmptyState
        title="This expense claim does not exist or you cannot see it."
        icon="search"
        action={<LinkButton href="/expenses">Back to expenses</LinkButton>}
      />
    </Page>
  );
}
