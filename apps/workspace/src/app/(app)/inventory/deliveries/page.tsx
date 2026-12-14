import {
  DEFAULT_ROWS,
  DELIVERY_ORDER_STATUSES,
  ROWS_OPTIONS,
  pageWindow,
  type DeliveryOrderListItem,
  type DeliveryOrderStatus,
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
import { getPermissionCheck } from '@/lib/live-permissions';
import { listDeliveryOrders } from '@/lib/api-deliveries';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { when } from '@/lib/kernel-format';
import { clearFiltersHref, readList, type RawParams } from '@/lib/list-params';

import { ListPager } from '../../invoices/_components/list-pager';
import { DELIVERIES_PATH, NO_STOCK_ACCESS } from './_lib/model';
import { deliveryFailure } from './_lib/failure';
import { DeliveriesFilters } from './deliveries-filters';

export const metadata: Metadata = { title: 'Delivery orders · Business OS' };
export const dynamic = 'force-dynamic';

function listSpec(warehouseIds: readonly string[]) {
  return {
    multi: { status: DELIVERY_ORDER_STATUSES, warehouseId: warehouseIds },
    rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
  };
}

export default async function DeliveriesPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const session = await requireStaffSession(DELIVERIES_PATH);
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode) => (
    <HubLayout
      entryId="supply.delivery-orders"
      title="Delivery orders"
      activeHref={DELIVERIES_PATH}
      can={can}
      actions={
        can('inventory.delivery.prepare') ? (
          <LinkButton href={`${DELIVERIES_PATH}/new`}>New delivery order</LinkButton>
        ) : undefined
      }
    >
      {children}
    </HubLayout>
  );

  if (!can('inventory.stock.read')) {
    return hub(
      <Alert tone="info" role="status" title={NO_STOCK_ACCESS}>
        <Link href="/">Back to the start page</Link>
      </Alert>,
    );
  }

  const params = await searchParams;
  let warehouses: Awaited<ReturnType<typeof listWarehouses>> = [];
  let warehouseProblem: string | null = null;
  try {
    warehouses = await listWarehouses(session, { status: ['active'] });
  } catch (error) {
    warehouseProblem = deliveryFailure(error, 'load').message;
  }
  const spec = listSpec(warehouses.map((warehouse) => warehouse.id));
  const list = readList(params, spec);
  let window = pageWindow(list.page, list.rows);
  let items: DeliveryOrderListItem[] = [];
  let total = 0;
  let problem = warehouseProblem;
  if (problem === null) {
    try {
      ({ items, total } = await listDeliveryOrders(session, {
        ...(list.q ? { q: list.q } : {}),
        status: list.multi.status as DeliveryOrderStatus[],
        warehouseId: list.multi.warehouseId,
        limit: window.limit,
        offset: window.offset,
      }));
      window = pageWindow(list.page, list.rows, total);
      if (items.length === 0 && total > 0) {
        ({ items, total } = await listDeliveryOrders(session, {
          ...(list.q ? { q: list.q } : {}),
          status: list.multi.status as DeliveryOrderStatus[],
          warehouseId: list.multi.warehouseId,
          limit: window.limit,
          offset: window.offset,
        }));
        window = pageWindow(list.page, list.rows, total);
      }
    } catch (error) {
      problem = deliveryFailure(error, 'load').message;
    }
  }
  const filtersOn =
    list.q !== undefined || list.multi.status.length > 0 || list.multi.warehouseId.length > 0;
  return hub(
    <>
      <HubDescription>
        Goods set aside for confirmed sales orders, from draft to delivered.
      </HubDescription>
      <DeliveriesFilters
        warehouses={warehouses}
        status={list.multi.status}
        warehouseId={list.multi.warehouseId}
        rows={list.rows}
      />
      {problem ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {problem === null ? (
        <ResultCount shown={items.length} total={total} noun="delivery order" />
      ) : null}
      {problem === null && items.length === 0 ? (
        filtersOn ? (
          <EmptyState
            title="No delivery orders match"
            action={
              <Link href={clearFiltersHref(DELIVERIES_PATH, params, spec)}>Clear filters</Link>
            }
          />
        ) : (
          <EmptyState title="No delivery orders yet">
            Create one from a confirmed sales order.
          </EmptyState>
        )
      ) : null}
      {problem === null && items.length > 0 ? (
        <Table caption="Delivery orders" minWidth={900}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>Sales order</Th>
              <Th>Customer</Th>
              <Th align="end">Lines</Th>
              <Th>Status</Th>
              <Th>Dispatched</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((row) => (
              <tr key={row.id}>
                <Th scope="row">
                  <Link href={`${DELIVERIES_PATH}/${row.id}`}>{row.number ?? 'Draft'}</Link>
                </Th>
                <Td>
                  <Link href={`/sales-orders/${row.salesOrderId}`}>{row.salesOrderNumber}</Link>
                </Td>
                <Td>{row.customerName}</Td>
                <Td align="end">{row.lineCount}</Td>
                <Td>
                  <StockStatusBadge kind="delivery" status={row.status} />
                </Td>
                <Td>{row.dispatchedAt ? when(row.dispatchedAt) : null}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {problem === null && total > list.rows ? (
        <ListPager
          pathname={DELIVERIES_PATH}
          current={params}
          window={window}
          total={total}
          label="Delivery order pages"
        />
      ) : null}
    </>,
  );
}
