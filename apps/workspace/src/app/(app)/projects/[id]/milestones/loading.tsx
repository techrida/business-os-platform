import { Skeleton } from '@/components/ui/panel';

export default function MilestonesLoading() {
  return (
    <>
      <p role="status">Loading project milestones…</p>
      <div aria-busy="true">
        <Skeleton height={40} />
        <Skeleton height={160} />
      </div>
    </>
  );
}
