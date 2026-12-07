import { EmptyState } from '@/components/ui/empty-state';
import { LinkButton } from '@/components/ui/button';
import { Page } from '@/components/ui/page';

export default function ContractNotFound() {
  return (
    <Page>
      <EmptyState
        title="We could not find that contract."
        icon="inbox"
        action={
          <LinkButton href="/contracts" variant="secondary">
            Back to contracts
          </LinkButton>
        }
      >
        It may have been removed, or your roles do not include it.
      </EmptyState>
    </Page>
  );
}
