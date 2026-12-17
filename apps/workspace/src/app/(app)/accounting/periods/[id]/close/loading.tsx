import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while the close checklist loads. */
export default function CloseChecklistLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading the close checklist
      </p>
      <Page aria-busy="true">
        <PageHeader title="Close checklist" />
        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={20} width="30%" />
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Card>
      </Page>
    </>
  );
}
