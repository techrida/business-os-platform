import { EmptyState } from '@/components/ui/empty-state';
import { LinkButton } from '@/components/ui/button';
import { Page } from '@/components/ui/page';

export default function EmployeeNotFound() {
  return (
    <Page>
      <EmptyState
        title="We could not find that employee."
        action={
          <LinkButton href="/people" variant="secondary">
            Back to employees
          </LinkButton>
        }
      />
    </Page>
  );
}
