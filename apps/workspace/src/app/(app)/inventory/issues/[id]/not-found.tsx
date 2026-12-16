import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';

export default function StockIssueNotFound() {
  return (
    <EmptyState
      title="Issue not found"
      action={<Link href="/inventory/issues">Back to issues</Link>}
    >
      It may belong to another company, or the link is wrong.
    </EmptyState>
  );
}
