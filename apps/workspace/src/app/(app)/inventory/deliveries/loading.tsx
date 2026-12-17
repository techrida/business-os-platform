import { Card } from '@/components/ui/card';
import { HubLayout } from '@/components/ui/hub-layout';
import { Skeleton } from '@/components/ui/panel';

export default function DeliveriesLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading delivery orders
      </p>
      <HubLayout
        entryId="supply.delivery-orders"
        title="Delivery orders"
        activeHref="/inventory/deliveries"
        can={() => false}
      >
        <Card aria-busy="true" aria-hidden="true">
          <Skeleton height={44} />
          <div style={{ display: 'grid', gap: 16, marginTop: 20 }}>
            <Skeleton height={42} />
            <Skeleton height={42} />
            <Skeleton height={42} />
          </div>
        </Card>
      </HubLayout>
    </>
  );
}
