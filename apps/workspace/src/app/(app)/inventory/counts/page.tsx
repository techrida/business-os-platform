import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  pageWindow,
  STOCK_COUNT_STATUSES,
  type StockCountListItem,
  type StockCountStatus,
  type WarehouseView,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { Table, Td, Th } from '@/components/ui/table';
import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { listStockCounts } from '@/lib/api-stock-counts';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { clearFiltersHref, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { CountsFilters } from './counts-filters';
import { countFailure, NO_COUNT_ACCESS } from './_lib/failure';
import { STOCK_COUNT_SCOPE_LABEL } from './_lib/model';
import styles from './counts.module.css';

export const metadata: Metadata = { title: 'Stock counts · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/inventory/counts';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIST = {
  multi: { status: STOCK_COUNT_STATUSES, warehouseId: GUID },
  single: {},
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

export default async function CountsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await requireStaffSession(PATH);
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode) => (
    <HubLayout
      entryId="supply.stock-tasks"
      title="Stock tasks"
      activeHref={PATH}
      can={can}
      actions={
        can('inventory.count.manage') ? (
          <LinkButton href={PATH + '/new'}>New count</LinkButton>
        ) : undefined
      }
    >
      {children}
    </HubLayout>
  );

  if (!can('inventory.stock.read')) {
    return hub(
      <Alert
        tone="info"
        role="status"
        title={NO_COUNT_ACCESS}
        actions={
          <LinkButton href="/" variant="secondary">
            Back to the start page
          </LinkButton>
        }
      >
        Ask an administrator if you need to see stock counts.
      </Alert>,
    );
  }

  const params = await searchParams;
  const list = readList(params, LIST);
  let window = pageWindow(list.page, list.rows);
  let rows: StockCountListItem[] = [];
  let total = 0;
  let warehouses: WarehouseView[] = [];
  let problem: string | null = null;
  try {
    const [warehouseRows, result] = await Promise.all([
      listWarehouses(session, { status: ['active'] }),
      listStockCounts(session, {
        ...(list.q !== undefined ? { q: list.q } : {}),
        status: list.multi.status as StockCountStatus[],
        warehouseId: list.multi.warehouseId,
        limit: window.limit,
        offset: window.offset,
      }),
    ]);
    warehouses = warehouseRows;
    window = pageWindow(list.page, list.rows, result.total);
    if (result.items.length === 0 && result.total > 0) {
      const retry = await listStockCounts(session, {
        ...(list.q !== undefined ? { q: list.q } : {}),
        status: list.multi.status as StockCountStatus[],
        warehouseId: list.multi.warehouseId,
        limit: window.limit,
        offset: window.offset,
      });
      window = pageWindow(list.page, list.rows, retry.total);
      rows = retry.items;
      total = retry.total;
    } else {
      rows = result.items;
      total = result.total;
    }
  } catch (error) {
    problem = countFailure(error);
  }
  const filtersOn =
    list.q !== undefined || list.multi.status.length > 0 || list.multi.warehouseId.length > 0;

  return hub(
    <>
      <h2 className={styles.heading}>Counts</h2>
      <HubDescription>
        Count stock on the shelf, then review the differences before stock changes.
      </HubDescription>
      <CountsFilters
        status={list.multi.status}
        warehouseId={list.multi.warehouseId}
        warehouses={warehouses.map(({ id, code, name }) => ({ id, code, name }))}
        rows={list.rows}
      />
      {problem ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {problem === null ? <ResultCount shown={rows.length} total={total} noun="count" /> : null}
      {problem === null && rows.length === 0 ? (
        filtersOn ? (
          <EmptyState title="No counts match">
            <Link href={clearFiltersHref(PATH, params, LIST)}>Clear filters</Link>
          </EmptyState>
        ) : (
          <EmptyState title="No counts yet">
            Start a count when it is time to check stock on the shelf.
          </EmptyState>
        )
      ) : null}
      {problem === null && rows.length > 0 ? (
        <Table caption="Stock counts" minWidth={780}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>Warehouse</Th>
              <Th>Scope</Th>
              <Th>Status</Th>
              <Th>Counted</Th>
              <Th>Variance</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <Th scope="row">
                  <Link href={`${PATH}/${row.id}`}>{row.number ?? 'Draft'}</Link>
                </Th>
                <Td>{row.warehouseCode}</Td>
                <Td>{STOCK_COUNT_SCOPE_LABEL[row.scopeKind]}</Td>
                <Td>
                  <StockStatusBadge kind="count" status={row.status} />
                </Td>
                <Td>
                  {row.countedLineCount} of {row.lineCount}
                </Td>
                <Td>—</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {problem === null && total > list.rows ? (
        <ListPager
          pathname={PATH}
          current={params}
          window={window}
          total={total}
          label="Count pages"
        />
      ) : null}
    </>,
  );
}
