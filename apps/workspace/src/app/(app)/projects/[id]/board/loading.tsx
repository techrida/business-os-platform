import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function ProjectBoardLoading() {
  return (
    <Page aria-busy="true">
      <PageHeader title="Project board" />
      <p className="sr-only" role="status">
        Loading work items
      </p>
      <Skeleton height={40} />
      <Skeleton height={180} />
    </Page>
  );
}
