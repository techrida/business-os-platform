import { Skeleton } from '@/components/ui/panel';

export default function BankStatementsLoading() {
  return (
    <div aria-label="Loading statements">
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} height={44} />
      ))}
    </div>
  );
}
