import { Card } from '@/components/ui/card';
import { HubLayout } from '@/components/ui/hub-layout';
import { Skeleton } from '@/components/ui/panel';

export default function TransfersLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading transfers
      </p>
      <HubLayout
        entryId="supply.stock-tasks"
        title="Transfers"
        activeHref="/inventory/transfers"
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
