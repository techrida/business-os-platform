import { Skeleton } from '@/components/ui/panel';

export default function UnassignedLoading() {
  return (
    <div aria-label="Loading unassigned receipts">
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} height={44} />
      ))}
    </div>
  );
}
