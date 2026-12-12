import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page } from '@/components/ui/page';

/** A connection id that does not exist, belongs to another company or may not be opened. */
export default function ConnectionNotFound() {
  return (
    <Page width="narrow">
      <Breadcrumb
        items={[
          { label: 'Connections', href: '/settings/integrations/connections' },
          { label: 'Not found' },
        ]}
      />
      <EmptyState
        title="This connection could not be found."
        icon="search"
        action={
          <LinkButton href="/settings/integrations/connections">Back to connections</LinkButton>
        }
      >
        The link may be old, or the connection may belong to another company.
      </EmptyState>
    </Page>
  );
}
