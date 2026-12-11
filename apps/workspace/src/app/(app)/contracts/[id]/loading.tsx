import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while one contract loads: a facts-shaped card and a totals-shaped card, so nothing jumps. */
export default function ContractLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading the contract
      </p>
      <Page aria-busy="true">
        <PageHeader title="Contract" />

        <Card aria-hidden="true">
          <Skeleton height={20} width="30%" />
          <div style={{ display: 'grid', gap: 20, marginTop: 24 }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Card>
        <Card aria-hidden="true">
          <Skeleton height={20} width="30%" />
          <div style={{ display: 'grid', gap: 20, marginTop: 24 }}>
            <Skeleton height={32} />
            <Skeleton height={32} />
          </div>
        </Card>
      </Page>
    </>
  );
}
