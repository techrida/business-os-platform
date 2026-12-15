import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  STOCK_TRANSFER_STATUSES,
  pageWindow,
  type StockTransferListItem,
  type StockTransferStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { ResultCount } from '@/components/ui/filter-bar';
import { Table, Td, Th } from '@/components/ui/table';
import { listStockTransfers } from '@/lib/api-stock-transfers';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { when } from '@/lib/kernel-format';
import { clearFiltersHref, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { transferFailure } from './_lib/failure';
import { NO_STOCK_ACCESS, TRANSFERS_PATH } from './_lib/model';
import { TransfersFilters } from './transfers-filters';

export const metadata: Metadata = { title: 'Transfers · Business OS' };
export const dynamic = 'force-dynamic';

export default async function TransfersPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const session = await requireStaffSession(TRANSFERS_PATH);
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode) => (
    <HubLayout
      entryId="supply.stock-tasks"
      title="Transfers"
      activeHref={TRANSFERS_PATH}
      can={can}
      actions={
        can('inventory.stock.move') ? (
          <LinkButton href={`${TRANSFERS_PATH}/new`}>New transfer</LinkButton>
        ) : undefined
      }
    >
      {children}
    </HubLayout>
  );

  if (!hasGrant(grants, 'inventory.stock.read')) {
    return hub(
      <Alert tone="info" role="status" title={NO_STOCK_ACCESS}>
        <Link href="/">Back to the start page</Link>
      </Alert>,
    );
  }

  const params = await searchParams;
  let warehouses: Awaited<ReturnType<typeof listWarehouses>> = [];
  let problem: string | null = null;
  try {
    warehouses = await listWarehouses(session, { status: ['active'] });
  } catch (error) {
    problem = transferFailure(error, 'load').message;
  }
  const LIST = {
    multi: {
      status: STOCK_TRANSFER_STATUSES,
      warehouseId: warehouses.map((warehouse) => warehouse.id),
    },
    rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
  } as const;
  const list = readList(params, LIST);
  let window = pageWindow(list.page, list.rows);
  let items: StockTransferListItem[] = [];
  let total = 0;
  if (problem === null) {
    try {
      const fetchPage = () =>
        listStockTransfers(session, {
          ...(list.q ? { q: list.q } : {}),
          status: list.multi.status as StockTransferStatus[],
          warehouseId: list.multi.warehouseId,
          limit: window.limit,
          offset: window.offset,
        });
      let result = await fetchPage();
      const clamped = pageWindow(list.page, list.rows, result.total);
      if (result.items.length === 0 && result.total > 0 && clamped.page !== window.page) {
        window = clamped;
        result = await fetchPage();
      } else {
        window = clamped;
      }
      items = result.items;
      total = result.total;
    } catch (error) {
      problem = transferFailure(error, 'load').message;
    }
  }
  const filtersOn =
    list.q !== undefined || list.multi.status.length > 0 || list.multi.warehouseId.length > 0;

  return hub(
    <>
      <HubDescription>
        Stock moved between locations and warehouses. The value does not change.
      </HubDescription>
      <TransfersFilters
        warehouses={warehouses.map(({ id, code, name }) => ({ id, code, name }))}
        status={list.multi.status}
        warehouseId={list.multi.warehouseId}
        rows={list.rows !== DEFAULT_ROWS ? list.rows : undefined}
      />
      {problem ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {problem === null ? <ResultCount shown={items.length} total={total} noun="transfer" /> : null}
      {problem === null && items.length === 0 ? (
        filtersOn ? (
          <EmptyState
            title="No transfers match"
            action={
              <Link href={clearFiltersHref(TRANSFERS_PATH, params, LIST)}>Clear filters</Link>
            }
          />
        ) : (
          <EmptyState title="No transfers yet">
            Move stock to another location or warehouse.
          </EmptyState>
        )
      ) : null}
      {problem === null && items.length > 0 ? (
        <>
          <Table caption="Transfers" minWidth={760}>
            <thead>
              <tr>
                <Th>Number</Th>
                <Th>From</Th>
                <Th>To</Th>
                <Th>Status</Th>
                <Th>Dispatched</Th>
                <Th>Received</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id}>
                  <Th scope="row">
                    <Link href={`${TRANSFERS_PATH}/${row.id}`}>{row.number ?? 'Draft'}</Link>
                  </Th>
                  <Td>{row.fromWarehouseCode}</Td>
                  <Td>{row.toWarehouseCode}</Td>
                  <Td>
                    <StockStatusBadge kind="transfer" status={row.status} />
                  </Td>
                  <Td>{row.dispatchedOn ? when(row.dispatchedOn, 'date') : null}</Td>
                  <Td>{row.receivedOn ? when(row.receivedOn, 'date') : null}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {total > list.rows ? (
            <ListPager
              pathname={TRANSFERS_PATH}
              current={params}
              window={window}
              total={total}
              label="Transfer pages"
            />
          ) : null}
        </>
      ) : null}
    </>,
  );
}
