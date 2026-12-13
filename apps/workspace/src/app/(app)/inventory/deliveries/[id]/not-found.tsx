import Link from 'next/link';

import { EmptyState } from '@/components/ui/empty-state';

export default function DeliveryOrderNotFound() {
  return (
    <EmptyState
      title="Delivery order not found"
      action={<Link href="/inventory/deliveries">Back to delivery orders</Link>}
    >
      It may belong to another company, or the link is wrong.
    </EmptyState>
  );
}
