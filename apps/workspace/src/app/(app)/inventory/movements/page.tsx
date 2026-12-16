import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  STOCK_MOVEMENT_TYPES,
  pageWindow,
  type StockMovementRow,
  type StockMovementType,
  type WarehouseView,
} from '@bos/contracts';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { getCatalogItem } from '@/lib/api-catalogue';
import { listStockMovements } from '@/lib/api-stock';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { clearFiltersHref, hrefWith, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { describeError } from '../../settings/admin-errors';
import { MOVEMENTS_PATH, NO_STOCK_ACCESS } from '../stock/_lib/model';
import { MovementLedger } from './_components/movement-ledger';
import { MovementsFilters } from './movements-filters';

export const metadata: Metadata = { title: 'Stock movements · Business OS' };
export const dynamic = 'force-dynamic';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export default async function MovementsPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const session = await requireStaffSession(MOVEMENTS_PATH);
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode, actions?: ReactNode) => (
    <HubLayout
      entryId="supply.stock"
      title="Movements"
      activeHref={MOVEMENTS_PATH}
      can={can}
      actions={actions}
    >
      {children}
    </HubLayout>
  );

  if (!hasGrant(grants, 'inventory.stock.read')) {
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
  let warehouses: WarehouseView[] = [];
  let problem: string | null = null;
  try {
    warehouses = await listWarehouses(session, { status: ['active'] });
  } catch (err) {
    problem = describeError(err, 'view movements');
  }

  const LIST = {
    search: false,
    multi: { warehouseId: warehouses.map((w) => w.id), movementType: STOCK_MOVEMENT_TYPES },
    single: { itemId: /^[0-9a-f-]{36}$/i, from: DAY, to: DAY },
    rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
  } as const;
  const list = readList(params, LIST);
  const { warehouseId } = list.multi;
  const movementType = list.multi.movementType as StockMovementType[];
  const { itemId, from, to } = list.single;
  const filtersOn =
    warehouseId.length > 0 ||
    movementType.length > 0 ||
    itemId !== undefined ||
    from !== undefined ||
    to !== undefined;

  let rows: StockMovementRow[] | null = null;
  let total = 0;
  let window = pageWindow(list.page, list.rows);
  if (problem === null) {
    try {
      const fetchPage = () =>
        listStockMovements(session, {
          ...(itemId !== undefined ? { itemId } : {}),
          warehouseId,
          movementType,
          ...(from !== undefined ? { from } : {}),
          ...(to !== undefined ? { to } : {}),
          limit: window.limit,
          offset: window.offset,
        });
      let result = await fetchPage();
      // A page number past the end (a stale link) shows the last page instead of an empty table.
      const clamped = pageWindow(list.page, list.rows, result.total);
      if (result.items.length === 0 && result.total > 0 && clamped.page !== window.page) {
        window = clamped;
        result = await fetchPage();
      } else {
        window = clamped;
      }
      rows = result.items;
      total = result.total;
    } catch (err) {
      problem = describeError(err, 'view movements');
    }
  }

  let itemLabel: string | undefined;
  if (itemId !== undefined) {
    const first = rows?.[0];
    if (first !== undefined) {
      itemLabel = `${first.itemCode} ${first.itemName}`;
    } else if (hasGrant(grants, 'catalogue.read')) {
      itemLabel = await getCatalogItem(session, itemId).then(
        (item) => `${item.code} ${item.name}`,
        () => 'Chosen item',
      );
    } else {
      itemLabel = 'Chosen item';
    }
  }
  const showValue = hasGrant(grants, 'inventory.cost.read');
  const showBalance = itemId !== undefined;

  return hub(
    <>
      <HubDescription>
        Every stock movement, newest first. Choose one item to see its running balance.
      </HubDescription>
      <MovementsFilters
        warehouses={warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name }))}
        warehouseId={warehouseId}
        movementType={movementType}
        itemId={itemId}
        itemLabel={itemLabel}
        from={from ?? ''}
        to={to ?? ''}
        rows={list.rows !== DEFAULT_ROWS ? String(list.rows) : undefined}
        current={params}
      />
      {rows !== null ? <ResultCount shown={rows.length} total={total} noun="movement" /> : null}
      {problem !== null ? (
        <Alert tone="error" role="alert" title="Movements did not load">
          {problem}
        </Alert>
      ) : rows !== null && rows.length === 0 ? (
        <EmptyState
          title="No movements in this period"
          icon="search"
          action={
            filtersOn ? (
              <LinkButton href={clearFiltersHref(MOVEMENTS_PATH, params, LIST)} variant="secondary">
                Clear filters
              </LinkButton>
            ) : undefined
          }
        />
      ) : rows !== null ? (
        <>
          <MovementLedger rows={rows} showBalance={showBalance} showValue={showValue} />
          <ListPager
            pathname={MOVEMENTS_PATH}
            current={params}
            window={window}
            total={total}
            label="Movement pages"
          />
        </>
      ) : null}
    </>,
    can('inventory.report.read') ? (
      <LinkButton
        href={hrefWith('/inventory/reports/movements/export', params, {
          page: null,
          rows: null,
          movementType: null,
        })}
        variant="secondary"
      >
        Export CSV
      </LinkButton>
    ) : undefined,
  );
}
