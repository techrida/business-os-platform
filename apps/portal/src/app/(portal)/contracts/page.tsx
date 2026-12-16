import { DEFAULT_ROWS, pageWindow } from '@bos/contracts';
import { redirect } from 'next/navigation';

import styles from '@/components/portal/page.module.css';
import { EmptyState } from '@/components/ui/empty-state';
import { Pagination } from '@/components/ui/pagination';
import { ApiError } from '@/lib/api';
import { listPortalContracts } from '@/lib/api.contracts';
import { getPortalDisplay } from '@/lib/portal-display';
import { getSession } from '@/lib/session';

import { ContractsTable } from './_components/contracts-table';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Contracts' };

const LOGIN = '/auth/login?returnTo=%2Fcontracts';

export default async function ContractsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const session = await getSession();
  if (!session) redirect(LOGIN);

  const raw = await searchParams;
  const asked = typeof raw.page === 'string' ? Number.parseInt(raw.page, 10) : 1;
  const page = Number.isInteger(asked) && asked >= 1 ? asked : 1;

  let result: Awaited<ReturnType<typeof listPortalContracts>>;
  try {
    result = await listPortalContracts(session, { page, limit: DEFAULT_ROWS });
    const last = pageWindow(page, DEFAULT_ROWS, result.total).page;
    if (result.total > 0 && last !== page) {
      result = await listPortalContracts(session, { page: last, limit: DEFAULT_ROWS });
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect(LOGIN);
    if (error instanceof ApiError && error.status === 403) redirect('/no-access');
    throw error;
  }

  const display = await getPortalDisplay(session);
  const window = pageWindow(page, DEFAULT_ROWS, result.total);
  const pageHref = (n: number) => (n > 1 ? `/contracts?page=${n}` : '/contracts');
  const firstLink = Math.max(1, Math.min(window.page - 1, window.pageCount - 2));
  const pages = Array.from({ length: Math.min(3, window.pageCount) }, (_, index) => ({
    page: firstLink + index,
    href: pageHref(firstLink + index),
  }));

  return (
    <main className={styles.main}>
      <div className={styles.head}>
        <h1 className={styles.title}>Contracts</h1>
        <p className={styles.lede}>Contracts we send you to sign, and the ones you have signed.</p>
      </div>
      {result.total === 0 ? (
        <EmptyState title="No contracts yet.">
          When we send you a contract to sign, it will be listed here.
        </EmptyState>
      ) : (
        <>
          <ContractsTable items={result.items} display={display} />
          {window.pageCount > 1 ? (
            <Pagination
              label="Contract pages"
              summary={`Showing ${window.first}–${window.last} of ${result.total}`}
              {...(window.page > 1 ? { previousHref: pageHref(window.page - 1) } : {})}
              {...(window.page < window.pageCount ? { nextHref: pageHref(window.page + 1) } : {})}
              currentPage={window.page}
              pages={pages}
            />
          ) : null}
        </>
      )}
    </main>
  );
}
