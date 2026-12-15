import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function ReportLayoutsLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading report layouts
      </p>
      <Page aria-busy="true">
        <PageHeader title="Report layouts" />
        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={24} width="30%" />
            <Skeleton height={140} />
            <Skeleton height={140} />
          </div>
        </Card>
      </Page>
    </>
  );
}
