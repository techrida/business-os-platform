import {
  AGING_BUCKETS,
  type AgingGroupBy,
  type AgingInvoiceRef,
  type ArAgingReport,
  type ArAgingRow,
  type Currency,
  pageWindow,
} from '@bos/contracts';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { kathmanduDateString, type NumberSystems } from '@bos/locale';

import { listCustomers } from '@/components/p2/customers/api';
import { PagedFooter } from '@/components/p3/list-view';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { StatCard } from '@/components/ui/stat-card';
import { EmptyState } from '@/components/ui/empty-state';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { Page, PageHeader } from '@/components/ui/page';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { failureOf } from '@/lib/api-kernel';
import { getAgingPage } from '@/lib/api-receivables';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { money, when } from '@/lib/kernel-format';
import { hrefWith, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import {
  AGING_LIST_SPEC,
  BUCKET_CARD,
  BUCKET_LABEL,
  HOLD_LABEL,
  NO_PROJECT,
  isZeroAmount,
} from '../_lib/aging';
import styles from '../receivables.module.css';
import { AgingFilters } from './aging-filters';

export const metadata: Metadata = { title: 'Receivables aging · Business OS' };
export const dynamic = 'force-dynamic';

const HERE = '/receivables/aging';

/** One amount from the server. A zero is drawn quietly so the open buckets stand out. */
function Amount({
  value,
  currency,
  numberSystems,
}: {
  value: string;
  currency: Currency;
  numberSystems: NumberSystems;
}) {
  return (
    <span className={isZeroAmount(value) ? styles.zero : styles.amount}>
      {money(value, currency, numberSystems)}
    </span>
  );
}

function Notice({
  tone = 'error',
  title,
  children,
  reload = false,
}: {
  tone?: 'error' | 'info';
  title: string;
  children: string;
  reload?: boolean;
}) {
  return (
    <Page>
      <PageHeader title="Receivables aging" />
      <Alert
        tone={tone}
        role="alert"
        title={title}
        actions={reload ? <Link href={HERE}>Reload the aging report</Link> : null}
      >
        {children}
      </Alert>
    </Page>
  );
}

/**
 * Cards per currency: the total open and each bucket, every value the server's own string.
 * Currencies are never added together and no bucket is merged into another: nothing here sums.
 */
function BalanceCards({
  totals,
  numberSystems,
}: {
  totals: ArAgingReport['totals'];
  numberSystems: NumberSystems;
}) {
  return (
    <>
      {totals.map((total) => (
        <section
          key={total.currency}
          aria-label={`Open balances in ${total.currency}`}
          className={styles.bucketCards}
        >
          <StatCard
            label="Total open"
            icon="banknote"
            value={
              <span className={styles.moneyValue}>
                {money(total.totalOpen, total.currency, numberSystems)}
              </span>
            }
          />
          {AGING_BUCKETS.map((bucket) => (
            <StatCard
              key={bucket}
              label={BUCKET_LABEL[bucket]}
              icon={BUCKET_CARD[bucket].icon}
              tone={BUCKET_CARD[bucket].tone}
              value={
                <span className={styles.moneyValue}>
                  {money(total.buckets[bucket], total.currency, numberSystems)}
                </span>
              }
            />
          ))}
        </section>
      ))}
    </>
  );
}

function InvoiceLink({ invoice, link }: { invoice: AgingInvoiceRef; link: boolean }) {
  if (!link) return <>{invoice.number}</>;
  return <Link href={`/invoices/${encodeURIComponent(invoice.id)}`}>{invoice.number}</Link>;
}

/**
 * The promises to pay on this row's open invoices: the latest missed one (F1-Q33) and the next open one, each with
 * the invoice it was made on. Nothing when the customer has neither.
 */
function promiseNotes(row: ArAgingRow, invoiceLinks: boolean): ReactNode {
  const missed = row.promiseMissed && row.promiseMissedOn !== null;
  const open = row.openPromiseDate !== null;
  if (!missed && !open) return undefined;
  return (
    <span className={styles.promiseNotes}>
      {missed ? (
        <span className={styles.promiseMissed}>
          Missed promise to pay: {when(row.promiseMissedOn ?? '', 'date')}
          {row.promiseMissedInvoice !== null ? (
            <>
              {' on '}
              <InvoiceLink invoice={row.promiseMissedInvoice} link={invoiceLinks} />
            </>
          ) : null}
        </span>
      ) : null}
      {open ? (
        <span>
          Promised to pay by {when(row.openPromiseDate ?? '', 'date')}
          {row.openPromiseInvoice !== null ? (
            <>
              {' on '}
              <InvoiceLink invoice={row.openPromiseInvoice} link={invoiceLinks} />
            </>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

function AsOf({ date }: { date: string }) {
  return <time dateTime={date}>{when(date, 'date')}</time>;
}

function AgingTable({
  report,
  groupBy,
  numberSystems,
  invoiceLinks,
}: {
  report: ArAgingReport;
  groupBy: AgingGroupBy;
  numberSystems: NumberSystems;
  invoiceLinks: boolean;
}) {
  const byProject = groupBy === 'project';
  return (
    <Table
      caption={`Receivables aging as of ${when(report.asOf, 'date')}`}
      minWidth={1280}
      className={styles.withTotals ?? ''}
    >
      <thead>
        <tr>
          <Th>Customer</Th>
          {byProject ? <Th>Project</Th> : null}
          {AGING_BUCKETS.map((bucket) => (
            <Th key={bucket} align="end">
              {BUCKET_LABEL[bucket]}
            </Th>
          ))}
          <Th align="end">Total</Th>
          <Th>{HOLD_LABEL}</Th>
        </tr>
      </thead>
      <tbody>
        {report.rows.map((row) => (
          <tr key={`${row.customerId}-${row.projectId ?? 'none'}-${row.currency}`}>
            <Td>
              <div className={styles.customer}>
                <CellTitle
                  title={
                    <Link href={`/receivables/customers/${encodeURIComponent(row.customerId)}`}>
                      {row.customerName}
                    </Link>
                  }
                  meta={row.currency}
                  note={promiseNotes(row, invoiceLinks)}
                />
              </div>
            </Td>
            {byProject ? <Td>{row.projectName ?? NO_PROJECT}</Td> : null}
            {AGING_BUCKETS.map((bucket) => (
              <Td key={bucket} align="end" nowrap>
                <Amount
                  numberSystems={numberSystems}
                  value={row.buckets[bucket]}
                  currency={row.currency}
                />
              </Td>
            ))}
            <Td align="end" nowrap>
              <span className={styles.total}>
                <Amount
                  numberSystems={numberSystems}
                  value={row.totalOpen}
                  currency={row.currency}
                />
              </span>
            </Td>
            <Td className={styles.holdCell ?? ''}>
              {row.hasOpenHold ? <Badge tone="warning">{HOLD_LABEL}</Badge> : null}
            </Td>
          </tr>
        ))}
      </tbody>
      {report.totals.length > 0 ? (
        <tfoot>
          {report.totals.map((total) => (
            <tr key={total.currency}>
              <Th scope="row">Total {total.currency}</Th>
              {byProject ? <Td /> : null}
              {AGING_BUCKETS.map((bucket) => (
                <Td key={bucket} align="end" nowrap>
                  <Amount
                    numberSystems={numberSystems}
                    value={total.buckets[bucket]}
                    currency={total.currency}
                  />
                </Td>
              ))}
              <Td align="end" nowrap>
                <span className={styles.total}>
                  <Amount
                    numberSystems={numberSystems}
                    value={total.totalOpen}
                    currency={total.currency}
                  />
                </span>
              </Td>
              <Td />
            </tr>
          ))}
        </tfoot>
      ) : null}
    </Table>
  );
}

const NO_RECEIVABLES = (
  <Notice tone="info" title="Your roles do not include receivables">
    Receivables are for the accounts and finance team. Ask an administrator if you need access.
  </Notice>
);

export default async function ReceivablesAgingPage({
  searchParams,
}: {
  // Next 16: searchParams is a Promise.
  searchParams: Promise<RawParams>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const state = readList(params, AGING_LIST_SPEC);
  const groupBy = (state.single.groupBy ?? 'customer') as AgingGroupBy;
  const asOf = state.single.asOf;
  const customer = state.single.customer;
  const currency = state.single.currency as Currency | undefined;
  const pageHref = (page: number) => hrefWith(HERE, params, { page: page > 1 ? page : undefined });
  const session = await requireStaffSession(pageHref(state.page));
  const numberSystemsRead = getNumberSystems();

  // A person without ar.read is told so without the page fetching anything for them.
  // The live grants decide (Settings > Access), not the role defaults.
  const can = await getPermissionCheck(session);
  if (!can('ar.read')) return NO_RECEIVABLES;

  const filter = { groupBy, asOf, q: state.q, customer, currency, limit: state.rows };
  const readPage = (page: number) => getAgingPage(session, { ...filter, page });
  // Only the aging decides whether the page works: without the customers the filter drops that field.
  const [aging, customers] = await Promise.all([
    readPage(state.page).then(
      (result) => ({ result, problem: null }),
      (err: unknown) => {
        const f = failureOf(err);
        return { result: null, problem: { message: f.message, status: f.status } };
      },
    ),
    listCustomers(session, { limit: 100 }).then(
      (result) => result.items,
      () => null,
    ),
  ]);
  const { problem } = aging;
  let result = aging.result;
  let current = pageWindow(state.page, state.rows, result?.total);
  // A stale link past the last page lands on the last page instead of an empty table.
  if (result !== null && current.page !== state.page && result.total > 0) {
    result = await readPage(current.page).catch(() => result);
    current = pageWindow(current.page, state.rows, result?.total);
  }

  if (result === null) {
    if (problem?.status === 403) return NO_RECEIVABLES;
    return (
      <Notice title="The aging report did not load" reload>
        {problem?.message ?? 'The aging report did not load.'}
      </Notice>
    );
  }
  const { report } = result;

  // The chosen customer stays selectable even when it is not among the first customers read.
  const customerOptions =
    customers === null
      ? null
      : [
          ...customers.map((c) => ({ value: c.id, label: c.legalName })),
          ...(customer !== undefined && !customers.some((c) => c.id === customer)
            ? [{ value: customer, label: 'Selected customer' }]
            : []),
        ];

  const empty = report.rows.length === 0 && report.totals.length === 0;

  const numberSystems = await numberSystemsRead;
  return (
    <HubLayout entryId="core.receivables" title="Receivables aging" activeHref={HERE} can={can}>
      <HubDescription>
        Open balances by customer and days past due as of <AsOf date={report.asOf} />.
      </HubDescription>
      <AgingFilters
        groupBy={groupBy}
        asOf={asOf ?? ''}
        maxAsOf={kathmanduDateString(new Date())}
        customer={customer ?? ''}
        currency={currency ?? ''}
        customerOptions={customerOptions}
      />
      <BalanceCards numberSystems={numberSystems} totals={report.totals} />
      {empty ? (
        <EmptyState icon="banknote" title="No open receivables.">
          Nothing was owed as of <AsOf date={report.asOf} />. An invoice appears here once it is
          issued and not yet fully paid.
        </EmptyState>
      ) : (
        <AgingTable
          numberSystems={numberSystems}
          report={report}
          groupBy={groupBy}
          invoiceLinks={can('invoice.read')}
        />
      )}
      {current.pageCount > 1 ? (
        <PagedFooter page={current.page} pageCount={current.pageCount} href={pageHref} />
      ) : null}
    </HubLayout>
  );
}
