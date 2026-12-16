import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';

export default function AdjustmentNotFound() {
  return (
    <EmptyState
      title="Adjustment not found"
      action={<Link href="/inventory/adjustments">Back to adjustments</Link>}
    >
      It may belong to another company, or the link is wrong.
    </EmptyState>
  );
}
