import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while the payments made list loads: placeholders the shape of its rows. */
export default function PayoutsLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading payments
      </p>
      <Page aria-busy="true">
        <PageHeader title="Payments made" />

        <div aria-hidden="true" style={{ display: 'grid', gap: 12 }}>
          {[1, 2, 3, 4, 5].map((row) => (
            <Skeleton key={row} height={44} />
          ))}
        </div>
      </Page>
    </>
  );
}
