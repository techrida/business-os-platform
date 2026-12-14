import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function ReorderLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading reorder alerts and rules
      </p>
      <Page aria-busy="true">
        <PageHeader title="Stock" />
        <Card aria-hidden="true">
          <Skeleton height={24} width="30%" />
          <div style={{ display: 'grid', gap: 20, marginTop: 24 }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Card>
      </Page>
    </>
  );
}
