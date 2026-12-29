import { DEFAULT_ROWS, pageWindow } from '@bos/contracts';
import { redirect } from 'next/navigation';

import { Alert } from '@/components/portal/alert';
import { billingTabs } from '@/components/portal/billing-tabs';
import { KybPaymentNotice } from '@/components/portal/kyb-payment-notice';
import styles from '@/components/portal/page.module.css';
import { PortalTabs } from '@/components/portal/portal-tabs';
import { LinkButton } from '@/components/ui/button';
import { FilteredEmpty } from '@/components/portal/filtered-empty';
import { ListFilters } from '@/components/portal/list-filters';
import { EmptyState } from '@/components/ui/empty-state';
import { Pagination } from '@/components/ui/pagination';
import { ApiError } from '@/lib/api';
import { getPortalStatementStatus } from '@/lib/api.billing';
import {
  listPortalPayments,
  listPortalPaymentsPage,
  type PortalPaymentListItem,
} from '@/lib/api.billing';
import { matchesSelection, matchesText } from '@/lib/list-filter';
import {
  activeFilterLabels,
  clearFiltersHref,
  hrefWith,
  readList,
  type RawParams,
} from '@/lib/list-params';
import { getPortalDisplay } from '@/lib/portal-display';
import { readPortalKybVerified } from '@/lib/portal-kyb';
import { portalGrantCheck } from '@/lib/portal-grants';
import { getSession } from '@/lib/session';

import {
  PAYMENT_FILTER_LABELS,
  PAYMENT_FILTER_SPEC,
  PAYMENT_STATUS_OPTIONS,
} from './_components/payment-filters';
import { METHOD_LABEL } from './_components/payment-status';
import { PaymentList } from './_components/payment-list';

export const dynamic = 'force-dynamic';

const LOGIN = '/auth/login?returnTo=%2Fpayments';
const HERE = '/payments';

/**
 * The customer's own payments with their status. The API lists the session's party only, and the
 * strict list schema refuses a body with any other field (a 502, shown by the error page).
 */
export default async function PaymentsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await getSession();
  if (!session) redirect(LOGIN);
  const check = await portalGrantCheck(session);
  let kybVerified: boolean | null = null;
  try {
    kybVerified = await readPortalKybVerified(session);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(LOGIN);
    throw err;
  }
  const kybBlocked = kybVerified === false;
  const maySubmit = (check === null || check('portal.payment.submit')) && !kybBlocked;

  const statement = await getPortalStatementStatus(session).catch(() => ({ enabled: false }));
  const display = getPortalDisplay(session);
  const raw = await searchParams;
  const { submitted } = raw;
  const list = readList(raw, PAYMENT_FILTER_SPEC);
  const filtered = list.q !== undefined || list.multi.status.length > 0;
  const read = (page: number) => listPortalPaymentsPage(session, { page, limit: DEFAULT_ROWS });
  let items: PortalPaymentListItem[];
  let total: number;
  try {
    if (filtered) {
      items = await listPortalPayments(session);
      total = items.length;
    } else {
      let result = await read(list.page);
      // A stale link past the last page lands on the last page instead of an empty list.
      const last = pageWindow(list.page, DEFAULT_ROWS, result.total).page;
      if (last !== list.page && result.total > 0) result = await read(last);
      items = result.items;
      total = result.total;
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(LOGIN);
    if (err instanceof ApiError && err.status === 403) redirect('/no-access');
    throw err;
  }
  // With a filter the whole list (up to 1,000) is read and filtered here; without one the API pages it.
  const shown = filtered
    ? items.filter(
        (p) =>
          matchesSelection(list.multi.status, p.status) &&
          matchesText(list.q, [p.number, p.bankReference, METHOD_LABEL[p.method]]),
      )
    : items;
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
        <h1 className={styles.title}>Your payments</h1>
        <p className={styles.lede}>
          Payments you have sent us, and where each one stands with our finance team.
        </p>
        {maySubmit ? (
          <div>
            <LinkButton size="small" href="/payments/new">
              Submit a payment
            </LinkButton>
          </div>
        ) : null}
      </div>
      <PortalTabs label="Billing" tabs={billingTabs(statement.enabled)} />
      {kybBlocked ? <KybPaymentNotice isAdmin={session.roles.includes('customer_admin')} /> : null}
      {submitted === '1' ? (
        <Alert tone="success" role="status" className={styles.confirmation}>
          Thank you. We have your payment and proof. Our finance team will check it, and its status
          will change here from &ldquo;Awaiting verification&rdquo;.
        </Alert>
      ) : null}
      {total === 0 ? (
        <EmptyState
          title="No payments yet"
          icon="credit-card"
          action={
            maySubmit ? <LinkButton href="/payments/new">Submit a payment</LinkButton> : undefined
          }
        >
          When you send us a payment, upload your bank slip here so we can match it to your invoice.
        </EmptyState>
      ) : (
        <>
          <ListFilters
            searchLabel="Search payments"
            placeholder="Search receipt, method or reference"
            filters={[
              {
                name: 'status',
                label: 'Status',
                options: PAYMENT_STATUS_OPTIONS,
                value: list.multi.status,
                allLabel: 'All statuses',
                pluralLabel: 'statuses',
              },
            ]}
            shown={shown.length}
            total={filtered ? shown.length : total}
            noun="payment"
          />
          {shown.length === 0 ? (
            <FilteredEmpty
              noun="payments"
              labels={activeFilterLabels(list, PAYMENT_FILTER_LABELS)}
              clearHref={clearFiltersHref(HERE, raw, PAYMENT_FILTER_SPEC)}
            />
          ) : (
            <>
              <PaymentList items={shown} display={await display} />
              {!filtered && window.pageCount > 1 && (
                <Pagination
                  label="Payment pages"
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
