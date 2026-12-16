import { Skeleton } from '@/components/ui/panel';

export default function StatementImportLoading() {
  return (
    <div aria-label="Loading statement import">
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} height={44} />
      ))}
    </div>
  );
}
