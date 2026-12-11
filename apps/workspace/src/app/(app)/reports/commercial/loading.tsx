import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function CommercialDashboardLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading the commercial dashboard
      </p>
      <Page aria-busy="true">
        <PageHeader title="Commercial dashboard" />

        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={20} width="30%" />
            <Skeleton height={240} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Card>
      </Page>
    </>
  );
}
