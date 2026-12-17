import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export function PeopleListLoading({
  title,
  status,
  rows = 3,
}: {
  title: string;
  status: string;
  rows?: number;
}): React.JSX.Element {
  return (
    <>
      <p className="sr-only" role="status">
        {status}
      </p>
      <Page aria-busy="true">
        <PageHeader title={title} />
        <Card aria-hidden="true">
          <div style={{ display: 'grid', gap: 16 }}>
            <Skeleton height={20} width="30%" />
            {Array.from({ length: rows }, (_, index) => (
              <Skeleton key={index} height={44} />
            ))}
          </div>
        </Card>
      </Page>
    </>
  );
}
