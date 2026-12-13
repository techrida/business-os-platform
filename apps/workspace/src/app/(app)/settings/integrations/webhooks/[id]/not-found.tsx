import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page } from '@/components/ui/page';

/** A webhook id that does not exist, belongs to another company or may not be opened. */
export default function WebhookNotFound() {
  return (
    <Page width="narrow">
      <Breadcrumb
        items={[
          { label: 'Webhooks', href: '/settings/integrations/webhooks' },
          { label: 'Not found' },
        ]}
      />
      <EmptyState
        title="This webhook could not be found."
        icon="search"
        action={<LinkButton href="/settings/integrations/webhooks">Back to webhooks</LinkButton>}
      >
        The link may be old, or the webhook may have been deleted.
      </EmptyState>
    </Page>
  );
}
