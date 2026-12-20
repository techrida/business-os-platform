import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page } from '@/components/ui/page';

/** A party id that does not exist, was removed, or is not a party id at all. */
export default function PartyNotFound() {
  return (
    <Page width="narrow">
      <Breadcrumb items={[{ label: 'Parties', href: '/parties' }, { label: 'Not found' }]} />
      <EmptyState
        title="We could not find that party."
        icon="search"
        action={<LinkButton href="/parties">Back to parties</LinkButton>}
      >
        The link may be old, or the organization may have been removed.
      </EmptyState>
    </Page>
  );
}
