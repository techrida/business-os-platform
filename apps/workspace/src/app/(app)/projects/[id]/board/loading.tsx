import { Skeleton } from '@/components/ui/panel';

export default function ProjectBoardLoading() {
  return (
    <div aria-busy="true">
      <p className="sr-only" role="status">
        Loading work items
      </p>
      <Skeleton height={40} />
      <Skeleton height={180} />
    </div>
  );
}
