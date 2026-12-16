import {
  CUSTOMER_RETURN_STATUSES,
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  VENDOR_RETURN_STATUSES,
  pageWindow,
  type StockReturnKind,
  type StockReturnListItem,
  type StockReturnStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { TabNav } from '@/components/ui/tab-nav';
import { Table, Td, Th } from '@/components/ui/table';
import { listStockReturns } from '@/lib/api-stock-returns';
import { requireStaffSession } from '@/lib/bff';
import { when } from '@/lib/kernel-format';
import { readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { returnFailure } from './_lib/failure';
import { NO_STOCK_ACCESS, RETURNS_PATH } from './_lib/model';
import { ReturnsFilters } from './returns-filters';
import styles from './returns.module.css';

export const metadata: Metadata = { title: 'Returns · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await requireStaffSession(RETURNS_PATH);
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode) => (
    <HubLayout entryId="supply.stock-tasks" title="Stock tasks" activeHref={RETURNS_PATH} can={can}>
      {children}
    </HubLayout>
  );
  if (!can('inventory.stock.read')) {
    return hub(
      <Alert
        tone="info"
        role="status"
        title={NO_STOCK_ACCESS}
        actions={
          <LinkButton href="/" variant="secondary">
            Back to the start page
          </LinkButton>
        }
      >
        Ask an administrator if you need to see stock.
      </Alert>,
    );
  }

  const params = await searchParams;
  const rawKind = Array.isArray(params.kind) ? params.kind[0] : params.kind;
  const kind: StockReturnKind = rawKind === 'vendor' ? 'vendor' : 'customer';
  const statuses = kind === 'customer' ? CUSTOMER_RETURN_STATUSES : VENDOR_RETURN_STATUSES;
  const spec = {
    multi: { status: statuses },
    single: {},
    rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
  } as const;
  const list = readList(params, spec);
  let window = pageWindow(list.page, list.rows);
  let rows: StockReturnListItem[] = [];
  let total = 0;
  let problem: string | null = null;
  try {
    const fetchPage = () =>
      listStockReturns(session, {
        ...(list.q !== undefined ? { q: list.q } : {}),
        kind: [kind],
        status: list.multi.status as StockReturnStatus[],
        limit: window.limit,
        offset: window.offset,
      });
    let result = await fetchPage();
    window = pageWindow(list.page, list.rows, result.total);
    if (result.items.length === 0 && result.total > 0) {
      result = await fetchPage();
      window = pageWindow(list.page, list.rows, result.total);
    }
    rows = result.items;
    total = result.total;
  } catch (error) {
    problem = returnFailure(error, 'load').message;
  }
  const activeHref = `${RETURNS_PATH}?kind=${kind}`;

  return hub(
    <>
      <h2 className={styles.heading}>Returns</h2>
      <TabNav
        label="Return kind"
        items={[
          { href: `${RETURNS_PATH}?kind=customer`, label: 'From customers' },
          { href: `${RETURNS_PATH}?kind=vendor`, label: 'To vendors' },
        ]}
        activeHref={activeHref}
      />
      <ReturnsFilters kind={kind} status={list.multi.status} rows={list.rows} />
      {problem !== null ? (
        <Alert
          tone="error"
          role="alert"
          title="The returns did not load"
          actions={<Link href={RETURNS_PATH}>Try again</Link>}
        >
          {problem}
        </Alert>
      ) : null}
      {problem === null && rows.length === 0 ? (
        <EmptyState title="No returns yet">
          {kind === 'customer'
            ? 'A customer return starts from a dispatched delivery order.'
            : null}
        </EmptyState>
      ) : null}
      {problem === null && rows.length > 0 ? (
        <Table caption="Returns" minWidth={720}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>{kind === 'customer' ? 'Customer' : 'Vendor'}</Th>
              <Th>Source document</Th>
              <Th>Status</Th>
              <Th>Date</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <Th scope="row">
                  <Link href={`${RETURNS_PATH}/${row.id}`}>{row.number ?? 'Draft'}</Link>
                </Th>
                <Td>{row.partyName}</Td>
                <Td>{row.sourceNumber}</Td>
                <Td>
                  <StockStatusBadge kind="return" status={row.status} />
                </Td>
                <Td>{when(row.createdAt, 'date')}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {problem === null && total > list.rows ? (
        <ListPager
          pathname={RETURNS_PATH}
          current={params}
          window={window}
          total={total}
          label="Return pages"
        />
      ) : null}
    </>,
  );
}
