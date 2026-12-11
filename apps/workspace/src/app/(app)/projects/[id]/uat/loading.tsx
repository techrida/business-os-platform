import { PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function UatLoading() {
  return (
    <>
      <p role="status">Loading UAT packages…</p>
      <div aria-busy="true">
        <PageHeader headingLevel={2} title="UAT packages" />

        <Skeleton height={160} />
      </div>
    </>
  );
}
