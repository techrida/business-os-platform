import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function ReportsLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading statements
      </p>
      <Page aria-busy="true">
        <PageHeader title="Statements" />
        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={24} width="35%" />
            <Skeleton height={68} />
            <Skeleton height={68} />
          </div>
        </Card>
      </Page>
    </>
  );
}
