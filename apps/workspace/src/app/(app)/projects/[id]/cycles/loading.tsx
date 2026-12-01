import { Skeleton } from '@/components/ui/panel';

export default function CyclesLoading() {
  return (
    <div aria-busy="true">
      <p role="status">Loading project cycles…</p>
      <Skeleton height={40} />
      <Skeleton height={160} />
    </div>
  );
}
