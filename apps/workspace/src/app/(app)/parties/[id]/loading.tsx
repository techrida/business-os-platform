import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while one party loads: placeholder blocks for the header, identity and contacts. */
export default function PartyLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading party
      </p>
      <Page aria-busy="true">
        <PageHeader title="Party" />
        <Card aria-hidden="true">
          <Skeleton height={20} width="35%" />
          <div style={{ display: 'grid', gap: 20, marginTop: 24 }}>
            <Skeleton height={64} />
            <Skeleton height={140} />
            <Skeleton height={120} />
          </div>
        </Card>
      </Page>
    </>
  );
}
