import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function ItemsImportLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading item imports
      </p>
      <Page aria-busy="true">
        <PageHeader title="Import items and opening stock" />
        <Card aria-hidden="true">
          <Skeleton height={20} width="45%" />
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
