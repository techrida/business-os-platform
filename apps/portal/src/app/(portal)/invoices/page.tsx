import { DEFAULT_ROWS, pageWindow } from '@bos/contracts';
import { redirect } from 'next/navigation';

import { billingTabs } from '@/components/portal/billing-tabs';
import { FilteredEmpty } from '@/components/portal/filtered-empty';
import { ListFilters } from '@/components/portal/list-filters';
import styles from '@/components/portal/page.module.css';
import { PortalTabs } from '@/components/portal/portal-tabs';
import { EmptyState } from '@/components/ui/empty-state';
import { Pagination } from '@/components/ui/pagination';
import { ApiError } from '@/lib/api';
import { getPortalStatementStatus } from '@/lib/api.billing';
import { listPortalInvoicesPage } from '@/lib/api.billing';
import {
  activeFilterLabels,
  clearFiltersHref,
  hrefWith,
  readList,
  type RawParams,
} from '@/lib/list-params';
import { getPortalDisplay } from '@/lib/portal-display';
import { getSession } from '@/lib/session';

import { InvoiceList } from './_components/invoice-list';
import {
  INVOICE_FILTER_LABELS,
  INVOICE_FILTER_SPEC,
  KIND_OPTIONS,
} from './_components/invoice-filters';

export const dynamic = 'force-dynamic';

const LOGIN = '/auth/login?returnTo=%2Finvoices';
const HERE = '/invoices';

/**
 * The customer's own issued invoices and notes, one page at a time. The API lists issued documents
 * of the session's party only, filters by type and number and pages them, and the strict list schema
 * refuses anything else (a 502, shown by the error page), so a draft can never be listed here.
 */
export default async function InvoicesPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await getSession();
  if (!session) redirect(LOGIN);

  const statement = await getPortalStatementStatus(session).catch(() => ({ enabled: false }));
  const display = getPortalDisplay(session);
  const raw = await searchParams;
  const list = readList(raw, INVOICE_FILTER_SPEC);
  const read = (page: number) =>
    listPortalInvoicesPage(session, {
      kind: list.multi.kind,
      q: list.q,
      limit: DEFAULT_ROWS,
      offset: pageWindow(page, DEFAULT_ROWS).offset,
    });
  const filtered = list.q !== undefined || list.multi.kind.length > 0;
  let result;
  let none;
  try {
    result = await read(list.page);
    // A stale link past the last page lands on the last page instead of an empty list.
    const last = pageWindow(list.page, DEFAULT_ROWS, result.total).page;
    if (last !== list.page && result.total > 0) result = await read(last);
    // "No invoices yet" is about the customer, not the filters: an empty filtered page asks for any one row.
    none =
      result.total === 0 &&
      (!filtered ||
        (await listPortalInvoicesPage(session, { kind: [], limit: 1, offset: 0 })).total === 0);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(LOGIN);
    if (err instanceof ApiError && err.status === 403) redirect('/no-access');
    throw err;
  }
  const { items: shown, total } = result;
  const window = pageWindow(list.page, DEFAULT_ROWS, total);
  const pageHref = (page: number) => hrefWith(HERE, raw, { page: page > 1 ? page : undefined });
  const firstLink = Math.max(1, Math.min(window.page - 1, window.pageCount - 2));
  const pageLinks = Array.from({ length: Math.min(3, window.pageCount) }, (_, index) => ({
    page: firstLink + index,
    href: pageHref(firstLink + index),
  }));

  return (
    <main className={styles.main}>
      <div className={styles.head}>
        <h1 className={styles.title}>Your invoices</h1>
        <p className={styles.lede}>Invoices and notes we have issued to you appear here.</p>
      </div>
      <PortalTabs label="Billing" tabs={billingTabs(statement.enabled)} />
      {none ? (
        <EmptyState title="No invoices yet" icon="receipt">
          When we issue you an invoice, it will be listed here with its payment status.
        </EmptyState>
      ) : (
        <>
          <ListFilters
            searchLabel="Search invoices"
            placeholder="Search by invoice number"
            filters={[
              {
                name: 'kind',
                label: 'Type',
                options: KIND_OPTIONS,
                value: list.multi.kind,
                allLabel: 'All types',
                pluralLabel: 'types',
              },
            ]}
            shown={shown.length}
            total={total}
            noun="invoice"
          />
          {shown.length === 0 ? (
            <FilteredEmpty
              noun="invoices"
              labels={activeFilterLabels(list, INVOICE_FILTER_LABELS, 'Search')}
              clearHref={clearFiltersHref(HERE, raw, INVOICE_FILTER_SPEC)}
            />
          ) : (
            <>
              <InvoiceList items={shown} display={await display} />
              {window.pageCount > 1 && (
                <Pagination
                  label="Invoice pages"
                  summary={`Showing ${window.first}–${window.last} of ${total}`}
                  {...(window.page > 1 ? { previousHref: pageHref(window.page - 1) } : {})}
                  {...(window.page < window.pageCount
                    ? { nextHref: pageHref(window.page + 1) }
                    : {})}
                  currentPage={window.page}
                  pages={pageLinks}
                />
              )}
            </>
          )}
        </>
      )}
    </main>
  );
}
