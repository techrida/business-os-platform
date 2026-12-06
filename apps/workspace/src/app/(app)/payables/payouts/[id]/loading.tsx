import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while one payment loads: placeholders the shape of its facts. */
export default function PayoutLoading() {
  return (
    <Page aria-busy="true">
      <PageHeader title="Payment" />
      <p className="sr-only" role="status">
        Loading the payment
      </p>
      <div aria-hidden="true" style={{ display: 'grid', gap: 12 }}>
        {[1, 2, 3, 4, 5].map((row) => (
          <Skeleton key={row} height={44} />
        ))}
      </div>
    </Page>
  );
}
