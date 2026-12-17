import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function RevaluationDetailLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading revaluation detail
      </p>
      <Page aria-busy="true">
        <PageHeader title="Revaluation" />
        <Skeleton height={220} />
        <Skeleton height={280} />
      </Page>
    </>
  );
}
