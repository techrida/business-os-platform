import { Card } from '@/components/ui/card';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

/** Shown while the salary structures load. */
export default function SalaryStructuresLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading salary structures
      </p>
      <Page aria-busy="true">
        <PageHeader title="Salary structures" />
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
