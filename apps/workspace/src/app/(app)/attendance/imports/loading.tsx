import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function Loading() {
  return (
    <>
      <p role="status">Loading attendance imports…</p>
      <Page aria-busy="true">
        <PageHeader title="Attendance" />
        <Skeleton height={40} />
        <Skeleton height={160} />
      </Page>
    </>
  );
}
