import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function MilestonesLoading() {
  return (
    <Page aria-busy="true">
      <PageHeader title="Milestones" />
      <p role="status">Loading project milestones…</p>
      <Skeleton height={40} />
      <Skeleton height={160} />
    </Page>
  );
}
