import { PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function UatLoading() {
  return (
    <div aria-busy="true">
      <PageHeader headingLevel={2} title="UAT packages" />
      <p role="status">Loading UAT packages…</p>
      <Skeleton height={160} />
    </div>
  );
}
