import { EmptyState } from '@/components/ui/empty-state';
import { LinkButton } from '@/components/ui/button';

import { TRANSFERS_PATH } from '../_lib/model';

export default function TransferNotFound() {
  return (
    <EmptyState
      title="Transfer not found"
      action={
        <LinkButton href={TRANSFERS_PATH} variant="secondary">
          Back to transfers
        </LinkButton>
      }
    >
      It may belong to another company, or the link is wrong.
    </EmptyState>
  );
}
