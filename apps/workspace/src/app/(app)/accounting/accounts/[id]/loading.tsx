import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function AccountLedgerLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading account ledger
      </p>
      <Page aria-busy="true">
        <PageHeader title="Account ledger" />
        <Card aria-hidden="true">
          <Skeleton height={44} />
          <Skeleton height={220} />
        </Card>
      </Page>
    </>
  );
}
