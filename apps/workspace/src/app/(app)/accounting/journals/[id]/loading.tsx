import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function JournalLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading journal
      </p>
      <Page aria-busy="true">
        <PageHeader title="Journal" />
        <Card aria-hidden="true">
          <Skeleton height={200} />
        </Card>
      </Page>
    </>
  );
}
