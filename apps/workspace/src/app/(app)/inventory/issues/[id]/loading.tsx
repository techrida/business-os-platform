import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function StockIssueLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading issue
      </p>
      <Page aria-busy="true">
        <PageHeader title="Issue" />
        <Card aria-hidden="true">
          <Skeleton height={24} width="35%" />
          <div style={{ display: 'grid', gap: 16, marginTop: 20 }}>
            <Skeleton height={42} />
            <Skeleton height={42} />
            <Skeleton height={80} />
          </div>
        </Card>
      </Page>
    </>
  );
}
