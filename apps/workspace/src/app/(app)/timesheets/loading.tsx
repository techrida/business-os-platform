import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function Loading() {
  return (
    <>
      <p role="status">Loading timesheets…</p>
      <Page aria-busy="true">
        <PageHeader title="Timesheets" />

        <Skeleton height={40} />
        <Skeleton height={160} />
      </Page>
    </>
  );
}
