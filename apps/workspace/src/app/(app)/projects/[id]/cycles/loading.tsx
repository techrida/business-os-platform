import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function CyclesLoading() {
  return (
    <Page aria-busy="true">
      <PageHeader title="Cycles" />
      <p role="status">Loading project cycles…</p>
      <Skeleton height={40} />
      <Skeleton height={160} />
    </Page>
  );
}
