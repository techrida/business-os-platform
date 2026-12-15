import { Page, PageHeader } from '@/components/ui/page';
import { Panel, Skeleton } from '@/components/ui/panel';

export default function Loading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading depreciation runs
      </p>
      <Page aria-busy="true">
        <PageHeader title="Depreciation" />
        <Panel title="Loading depreciation runs">
          <Skeleton height={24} />
          <Skeleton height={24} />
          <Skeleton height={24} />
        </Panel>
      </Page>
    </>
  );
}
