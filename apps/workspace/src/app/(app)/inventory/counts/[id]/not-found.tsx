import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';

export default function CountNotFound() {
  return (
    <EmptyState
      title="Count not found"
      action={<Link href="/inventory/counts">Back to counts</Link>}
    >
      It may belong to another company, or the link is wrong.
    </EmptyState>
  );
}
