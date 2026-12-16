import { Skeleton } from '@/components/ui/panel';

export default function BankAccountLoading() {
  return (
    <div aria-label="Loading account book">
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} height={44} />
      ))}
    </div>
  );
}
