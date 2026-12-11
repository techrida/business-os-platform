import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while the chart of accounts loads. */
export default function ChartOfAccountsLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading the chart of accounts
      </p>
      <Page aria-busy="true">
        <PageHeader title="Chart of accounts" />

        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={20} width="30%" />
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Card>
      </Page>
    </>
  );
}
