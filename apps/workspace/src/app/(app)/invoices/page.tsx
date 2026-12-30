import {
  type ArAgingReport,
  DEFAULT_ROWS,
  INVOICE_KINDS,
  INVOICE_SORT_KEYS,
  INVOICE_STATUSES,
  type InvoiceKind,
  type InvoiceListItem,
  type InvoiceSortKey,
  type InvoiceStatus,
  type MoneyTotals,
  pageWindow,
  ROWS_OPTIONS,
  SETTLEMENT_STATUSES,
  SORT_DIRECTIONS,
  type SortDirection,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { NumberSystems } from '@bos/locale';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { Icon } from '@/components/ui/icon';
import { Page, PageHeader } from '@/components/ui/page';
import { StatCard } from '@/components/ui/stat-card';
import { SortableHeader } from '@/components/ui/sortable-header';
import { Table, Td, Th } from '@/components/ui/table';
import { MoneyTotalRows } from '@/components/p3/money-total-rows';
import {
  getInvoicesSummary,
  type InvoicePageFilter,
  type InvoicesSummary,
  listInvoicesPage,
} from '@/lib/api-billing';
import { failureOf } from '@/lib/api-kernel';
import { getAging } from '@/lib/api-receivables';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { money, when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';
import {
  activeFilterLabels,
  clearFiltersHref,
  hrefWith,
  type RawParams,
  readList,
} from '@/lib/list-params';

import { InvoiceFilters } from './_components/invoice-filters';
import styles from './_components/invoice.module.css';
import { ListPager } from './_components/list-pager';
import { ListStatusBadge } from './_components/list-status';
import { type Can, recordPaymentHref } from './_lib/gates';
import { kindMeta, settlementLabel, statusMeta } from './_lib/meta';

export const metadata: Metadata = { title: 'Invoices · Business OS' };
export const dynamic = 'force-dynamic';

function InvoiceRow({
  item,
  numberSystems,
  can,
}: {
  item: InvoiceListItem;
  numberSystems: NumberSystems;
  can: Can;
}) {
  const kind = kindMeta(item.kind).label;
  const name = item.number ?? `${kind} (${statusMeta(item.status).label.toLowerCase()})`;
  const href = `/invoices/${encodeURIComponent(item.id)}`;
  // The row's own derived settlement decides the button, whatever the Payment filter (U15b-Q2).
  const pay = recordPaymentHref(item, can, item.settlement);
  return (
    <tr>
      <Th scope="row">
        <Link href={href} className={styles.number}>
          {name}
        </Link>
      </Th>
      <Td>
        <span className={styles.customer}>{item.customerName}</span>
      </Td>
      <Td nowrap>
        <Badge tone="neutral">{kind}</Badge>
      </Td>
      <Td nowrap>
        {item.issueDate !== null ? (
          <time dateTime={item.issueDate}>{when(item.issueDate, 'date')}</time>
        ) : (
          <span className={styles.quiet}>Not issued</span>
        )}
      </Td>
      <Td nowrap>
        {item.dueDate !== null ? (
          <time dateTime={item.dueDate}>{when(item.dueDate, 'date')}</time>
        ) : (
          <span className={styles.quiet}>—</span>
        )}
      </Td>
      <Td align="end" nowrap pinned>
        <span className={styles.amount}>{money(item.total, item.currency, numberSystems)}</span>
      </Td>
      <Td nowrap pinned>
        <ListStatusBadge item={item} />
      </Td>
      <Td nowrap pinned>
        <span className={styles.rowActions}>
          {pay !== null ? (
            <LinkButton
              href={pay}
              variant="secondary"
              size="small"
              aria-label={`Record payment for ${name}`}
            >
              Record payment
            </LinkButton>
          ) : null}
          <Link href={href} className={styles.rowAction} aria-label={`View ${name}`}>
            <Icon name="chevron-right" size={20} />
          </Link>
        </span>
      </Td>
    </tr>
  );
}

/**
 * The count cards follow the filters; the Outstanding cards do not: they are the receivables aging totals (every
 * customer, as of today), one card per currency because amounts in different currencies are never added together.
 * Every figure is a string the server totalled; this page only formats it.
 */
function InvoiceStats({
  summary,
  outstanding,
  numberSystems,
}: {
  summary: InvoicesSummary | null;
  outstanding: ArAgingReport['totals'];
  numberSystems: NumberSystems;
}) {
  return (
    <section aria-label="Invoice summary" className={styles.stats}>
      {summary !== null ? (
        <StatCard label="Total invoices" value={summary.total} icon="receipt" />
      ) : null}
      {outstanding.map((total) => (
        <StatCard
          key={total.currency}
          label={outstanding.length > 1 ? `Outstanding · ${total.currency}` : 'Outstanding'}
          value={
            <span className={styles.moneyValue}>
              {money(total.totalOpen, total.currency, numberSystems)}
            </span>
          }
          icon="banknote"
          tone="error"
          detail="Not yet paid, all customers"
        />
      ))}
      {summary !== null ? (
        <>
          <StatCard label="Drafts" value={summary.byStatus.draft} icon="file-text" tone="neutral" />
          <StatCard
            label="Pending approval"
            value={summary.byStatus.submitted}
            icon="inbox"
            tone="warning"
          />
          <StatCard
            label="Issued"
            value={summary.byStatus.issued}
            icon="check-circle"
            tone="success"
          />
        </>
      ) : null}
    </section>
  );
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What the URL may carry. `readList` drops anything else, and a repeated param is several values. */
const LIST = {
  multi: {
    status: INVOICE_STATUSES,
    kind: INVOICE_KINDS,
    settlement: SETTLEMENT_STATUSES,
    customerId: GUID,
  },
  single: { issuedFrom: DAY, issuedTo: DAY, sort: INVOICE_SORT_KEYS, dir: SORT_DIRECTIONS },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const raw = await searchParams;
  const state = readList(raw, LIST);
  const { q, rows, multi, single } = state;
  const sort = single.sort as InvoiceSortKey | undefined;
  const dir: SortDirection = single.dir === 'desc' ? 'desc' : 'asc';
  const baseFilter = {
    kind: multi.kind,
    status: multi.status,
    settlement: multi.settlement,
    customerId: multi.customerId,
    issuedFrom: single.issuedFrom,
    issuedTo: single.issuedTo,
    q,
  };
  const filter: InvoicePageFilter = {
    ...baseFilter,
    ...(sort !== undefined ? { sort, dir } : {}),
  };
  const here = hrefWith('/invoices', raw, { page: state.page > 1 ? state.page : undefined });
  const session = await requireStaffSession(here);
  const [numberSystems, can] = await Promise.all([getNumberSystems(), getPermissionCheck(session)]);

  let items: InvoiceListItem[] | null = null;
  let total = 0;
  let totals: MoneyTotals | null = null;
  let window = pageWindow(state.page, rows);
  let summary: InvoicesSummary | null = null;
  let problem: { message: string; status: number } | null = null;
  // The open balances behind the Outstanding cards, for the people who may read receivables. Started with the list so
  // it costs no extra wait; a failure (or no ar.read) only leaves the cards out.
  const aging: Promise<ArAgingReport | null> = can('ar.read')
    ? getAging(session).catch((): null => null)
    : Promise.resolve(null);
  try {
    // The summary is the stat cards and the customer choices; a failure there hides them, not the table.
    const counts = getInvoicesSummary(session, baseFilter).catch(() => null);
    const page = await listInvoicesPage(session, {
      ...filter,
      limit: window.limit,
      offset: window.offset,
    });
    window = pageWindow(state.page, rows, page.total);
    items = page.items;
    total = page.total;
    totals = page.totals;
    // A page past the end (rows changed, or rows deleted) shows the last page instead of nothing.
    if (items.length === 0 && total > 0) {
      items = (
        await listInvoicesPage(session, { ...filter, limit: window.limit, offset: window.offset })
      ).items;
    }
    summary = await counts;
  } catch (err) {
    const f = failureOf(err);
    problem = { message: f.message, status: f.status };
  }
  const outstanding = problem === null ? ((await aging)?.totals ?? []) : [];
  const customers = summary?.customers ?? [];
  const customerName = new Map(customers.map((c) => [c.id, c.name]));
  const hiding = activeFilterLabels(
    { q, multi, single },
    {
      status: { label: 'Status', format: (v) => statusMeta(v as InvoiceStatus).label },
      kind: { label: 'Kind', format: (v) => kindMeta(v as InvoiceKind).label },
      settlement: { label: 'Payment', format: settlementLabel },
      customerId: { label: 'Customer', format: (v) => customerName.get(v) ?? 'Selected customer' },
      issuedFrom: { label: 'Issued from' },
      issuedTo: { label: 'Issued to' },
    },
    'Search',
  );
  const clearHref = clearFiltersHref('/invoices', raw, LIST);

  return (
    <Page>
      <PageHeader
        title="Invoices"
        description="Bill customers against sales orders or directly, then track payments."
        actions={
          can('invoice.draft') ? (
            <LinkButton href="/invoices/new" size="large">
              <span aria-hidden="true" className={styles.addIcon}>
                +
              </span>
              Create Invoice
            </LinkButton>
          ) : null
        }
      />

      {summary !== null || outstanding.length > 0 ? (
        <InvoiceStats summary={summary} outstanding={outstanding} numberSystems={numberSystems} />
      ) : null}

      <InvoiceFilters
        status={multi.status}
        kind={multi.kind}
        settlement={multi.settlement}
        customerId={multi.customerId}
        issuedFrom={single.issuedFrom}
        issuedTo={single.issuedTo}
        customers={customers}
        preserve={{ rows: rows === DEFAULT_ROWS ? undefined : String(rows) }}
      />
      {items !== null ? <ResultCount shown={items.length} total={total} noun="invoice" /> : null}

      {problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title={
            problem.status === 403
              ? 'Your roles do not include invoices'
              : 'The invoices did not load'
          }
          actions={problem.status !== 403 ? <Link href={here}>Reload the invoices</Link> : null}
        >
          {problem.status === 403
            ? 'Invoices are for the accounts and finance teams and for management. Ask an administrator if you need access.'
            : problem.message}
        </Alert>
      ) : items === null || items.length === 0 ? (
        hiding.length > 0 ? (
          <EmptyState icon="file-text" title="No invoices match these filters.">
            Nothing matches {hiding.join('; ')}. <Link href={clearHref}>Clear filters</Link>
          </EmptyState>
        ) : (
          <EmptyState icon="file-text" title="No invoices yet.">
            Draft an invoice here or from a sales order’s billing schedule.
          </EmptyState>
        )
      ) : (
        <div className={styles.tableCard}>
          <Table caption="Invoices" minWidth={1000} className={styles.listTable ?? ''}>
            <thead>
              <tr>
                <SortableHeader
                  label="Invoice"
                  sortKey="number"
                  sort={sort}
                  dir={dir}
                  pathname="/invoices"
                  params={raw}
                />
                <SortableHeader
                  label="Customer"
                  sortKey="customer"
                  sort={sort}
                  dir={dir}
                  pathname="/invoices"
                  params={raw}
                />
                <SortableHeader
                  label="Kind"
                  sortKey="kind"
                  sort={sort}
                  dir={dir}
                  pathname="/invoices"
                  params={raw}
                />
                <SortableHeader
                  label="Issued on"
                  sortKey="issueDate"
                  sort={sort}
                  dir={dir}
                  pathname="/invoices"
                  params={raw}
                />
                <SortableHeader
                  label="Due"
                  sortKey="dueDate"
                  sort={sort}
                  dir={dir}
                  pathname="/invoices"
                  params={raw}
                />
                <SortableHeader
                  label="Total"
                  sortKey="total"
                  sort={sort}
                  dir={dir}
                  pathname="/invoices"
                  params={raw}
                  align="end"
                  pinned
                />
                <SortableHeader
                  label="Status"
                  sortKey="status"
                  sort={sort}
                  dir={dir}
                  pathname="/invoices"
                  params={raw}
                  pinned
                />
                <Th pinned>Action</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <InvoiceRow numberSystems={numberSystems} key={item.id} item={item} can={can} />
              ))}
            </tbody>
            <MoneyTotalRows
              totals={totals}
              column={5}
              columns={8}
              pinned
              allPages={total > items.length}
              format={(amount, currency) => money(amount, currency, numberSystems)}
            />
          </Table>
          <ListPager
            pathname="/invoices"
            current={raw}
            window={window}
            total={total}
            label="Invoice pages"
          />
        </div>
      )}
    </Page>
  );
}
