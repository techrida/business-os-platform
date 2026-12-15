import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function RevaluationLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading revaluation runs
      </p>
      <Page aria-busy="true">
        <PageHeader title="Revaluation" />
        <Skeleton height={44} />
        <Skeleton height={240} />
      </Page>
    </>
  );
}
