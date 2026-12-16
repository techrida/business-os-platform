import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function ReconciliationLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading the reconciliation
      </p>
      <Page aria-busy="true">
        <PageHeader title="Reconciliation" />
        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={20} width="40%" />
            <Skeleton height={64} />
            <Skeleton height={180} />
          </div>
        </Card>
      </Page>
    </>
  );
}
