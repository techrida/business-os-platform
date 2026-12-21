import { Skeleton } from '@/components/ui/panel';

export default function ProjectBoardLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading work items
      </p>
      <div aria-busy="true">
        <Skeleton height={40} />
        <Skeleton height={180} />
      </div>
    </>
  );
}
