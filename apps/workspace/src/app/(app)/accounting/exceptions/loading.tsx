import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';
import { Card } from '@/components/ui/card';

export default function ExceptionsLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading posting exceptions
      </p>
      <Page aria-busy="true">
        <PageHeader title="Posting exceptions" />
        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={20} width="30%" />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Card>
      </Page>
    </>
  );
}
