import { Page } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function VatReturnDetailLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading...
      </p>
      <Page aria-busy="true">
        <Skeleton height={32} width="min(18rem, 100%)" />
        <Skeleton height={20} width="min(32rem, 100%)" />
        <Skeleton height={240} />
      </Page>
    </>
  );
}
