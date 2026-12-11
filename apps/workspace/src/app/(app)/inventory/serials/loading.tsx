import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while the serial and batch lists load. */
export default function SerialsLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading serial numbers
      </p>
      <Page aria-busy="true">
        <PageHeader title="Serials and batches" />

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
