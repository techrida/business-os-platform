import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while the verification queue loads: row-shaped placeholders so the page does not jump. */
export default function VerificationLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading verification cases
      </p>
      <Page aria-busy="true">
        <PageHeader title="Verification" />

        <Card aria-hidden="true">
          <Skeleton height={20} width="40%" />
          <div style={{ display: 'grid', gap: 20, marginTop: 24 }}>
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Card>
      </Page>
    </>
  );
}
