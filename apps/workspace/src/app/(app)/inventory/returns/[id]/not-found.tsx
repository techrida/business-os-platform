import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';

export default function ReturnNotFound() {
  return (
    <EmptyState
      title="Return not found"
      action={<Link href="/inventory/returns">Back to returns</Link>}
    >
      It may belong to another company, or the link is wrong.
    </EmptyState>
  );
}
