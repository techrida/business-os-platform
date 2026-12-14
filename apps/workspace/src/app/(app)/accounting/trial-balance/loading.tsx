import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function TrialBalanceLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading the trial balance
      </p>
      <Page aria-busy="true">
        <PageHeader title="Trial balance" />
        <Card aria-hidden="true">
          <Skeleton height={44} />
          <Skeleton height={250} />
        </Card>
      </Page>
    </>
  );
}
