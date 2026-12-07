import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Page } from '@/components/ui/page';

export default function SerialNotFound() {
  return (
    <Page>
      <EmptyState
        title="Serial number not found"
        action={
          <LinkButton href="/inventory/serials" variant="secondary">
            Back to serial numbers
          </LinkButton>
        }
      >
        It may belong to another company, or the link is wrong.
      </EmptyState>
    </Page>
  );
}
