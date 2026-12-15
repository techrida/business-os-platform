import { Skeleton } from '@/components/ui/panel';

export default function BankLoading() {
  return (
    <div aria-label="Loading bank and cash accounts">
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} height={44} />
      ))}
    </div>
  );
}
