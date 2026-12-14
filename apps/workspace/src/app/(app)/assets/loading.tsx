import { Page, PageHeader } from '@/components/ui/page';
import { Panel, Skeleton } from '@/components/ui/panel';
export default function Loading() {
  return (
    <Page>
      <PageHeader title="Assets" />
      <Panel title="Loading assets">
        <Skeleton height={24} />
        <Skeleton height={24} />
        <Skeleton height={24} />
      </Panel>
    </Page>
  );
}
