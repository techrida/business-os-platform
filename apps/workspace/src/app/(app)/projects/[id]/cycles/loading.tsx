import { Skeleton } from '@/components/ui/panel';

export default function CyclesLoading() {
  return (
    <>
      <p role="status">Loading project cycles…</p>
      <div aria-busy="true">
        <Skeleton height={40} />
        <Skeleton height={160} />
      </div>
    </>
  );
}
