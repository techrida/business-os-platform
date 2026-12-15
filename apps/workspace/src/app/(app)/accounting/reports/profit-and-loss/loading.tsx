import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function ProfitAndLossLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading profit and loss
      </p>
      <Page aria-busy="true">
        <PageHeader title="Profit and loss" />
        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={240} />
          </div>
        </Card>
      </Page>
    </>
  );
}
