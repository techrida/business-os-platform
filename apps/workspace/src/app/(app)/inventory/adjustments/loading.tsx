import { Card } from '@/components/ui/card';
import { HubLayout } from '@/components/ui/hub-layout';
import { Skeleton } from '@/components/ui/panel';

export default function AdjustmentsLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading stock adjustments
      </p>
      <HubLayout
        entryId="supply.stock-tasks"
        title="Stock tasks"
        activeHref="/inventory/adjustments"
        can={() => true}
      >
        <Card aria-hidden="true">
          <Skeleton height={20} width="40%" />
          <div style={{ display: 'grid', gap: 20, marginTop: 24 }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Card>
      </HubLayout>
    </>
  );
}
