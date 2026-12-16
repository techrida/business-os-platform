import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

export default function EmployeePayablesLoading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading employee payables
      </p>
      <Page aria-busy="true">
        <PageHeader title="Employee payables" />
        <div aria-hidden="true" style={{ display: 'grid', gap: 12 }}>
          {[1, 2, 3, 4, 5].map((row) => (
            <Skeleton key={row} height={44} />
          ))}
        </div>
      </Page>
    </>
  );
}
