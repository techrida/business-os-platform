import { Skeleton } from '@/components/ui/panel';

export default function MilestonesLoading() {
  return (
    <div aria-busy="true">
      <p role="status">Loading project milestones…</p>
      <Skeleton height={40} />
      <Skeleton height={160} />
    </div>
  );
}
