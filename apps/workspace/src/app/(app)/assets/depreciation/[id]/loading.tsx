import { Page, PageHeader } from '@/components/ui/page';
import { Panel, Skeleton } from '@/components/ui/panel';

export default function Loading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading depreciation run
      </p>
      <Page aria-busy="true">
        <PageHeader title="Depreciation run" />
        <Panel title="Loading depreciation run">
          <Skeleton height={24} />
          <Skeleton height={24} />
          <Skeleton height={24} />
        </Panel>
      </Page>
    </>
  );
}
