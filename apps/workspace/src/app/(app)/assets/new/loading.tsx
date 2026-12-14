import { Page, PageHeader } from '@/components/ui/page';
import { Panel, Skeleton } from '@/components/ui/panel';
export default function Loading() {
  return (
    <Page width="narrow">
      <PageHeader title="Add asset" />
      <Panel title="Loading form">
        <Skeleton height={24} />
        <Skeleton height={24} />
        <Skeleton height={24} />
      </Panel>
    </Page>
  );
}
