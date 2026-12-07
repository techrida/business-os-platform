import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  pageWindow,
  type CatalogCategoryView,
  type StockRow,
  type WarehouseView,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listCatalogCategories } from '@/lib/api-catalogue';
import { listStock } from '@/lib/api-stock';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { money, when } from '@/lib/kernel-format';
import { clearFiltersHref, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { describeError } from '../../settings/admin-errors';
import {
  LOCATION_KIND_LABEL,
  MOVEMENTS_PATH,
  NO_STOCK_ACCESS,
  STOCK_PATH,
  quantityText,
} from './_lib/model';
import { StockFilters } from './stock-filters';

export const metadata: Metadata = { title: 'Stock · Business OS' };
export const dynamic = 'force-dynamic';

function Row({ row, showValue }: { row: StockRow; showValue: boolean }) {
  const batch =
    row.batchNo === null
      ? undefined
      : `Batch ${row.batchNo}${row.expiryOn !== null ? ` · expires ${when(row.expiryOn, 'date')}` : ''}`;
  return (
    <tr>
      <Th scope="row">
        <CellTitle
          title={
            <Link href={`${MOVEMENTS_PATH}?itemId=${encodeURIComponent(row.itemId)}`}>
              {row.itemCode}
            </Link>
          }
          meta={row.itemName}
        />
      </Th>
      <Td nowrap>{row.warehouseCode}</Td>
      <Td>
        <CellTitle
          title={
            <>
              {row.locationCode}
              {row.locationKind !== 'storage' ? (
                <>
                  {' '}
                  <Badge tone="neutral">{LOCATION_KIND_LABEL[row.locationKind]}</Badge>
                </>
              ) : null}
            </>
          }
          note={batch}
        />
      </Td>
      <Td align="end" nowrap>
        {quantityText(row.quantity)} {row.unitCode}
      </Td>
      <Td align="end" nowrap>
        {quantityText(row.reserved)}
      </Td>
      <Td align="end" nowrap>
        {quantityText(row.available)}
      </Td>
      {showValue ? (
        <Td align="end" nowrap>
          {money(row.valueNpr ?? '0.00')}
        </Td>
      ) : null}
    </tr>
  );
}

export default async function StockPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await requireStaffSession(STOCK_PATH);
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);
  const hub = (children: React.ReactNode) => (
    <HubLayout entryId="supply.stock" title="Stock" activeHref={STOCK_PATH} can={can}>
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
  let categories: CatalogCategoryView[] = [];
  let problem: string | null = null;
  try {
    [warehouses, categories] = await Promise.all([
      listWarehouses(session, { status: ['active'] }),
      hasGrant(grants, 'catalogue.read')
        ? listCatalogCategories(session, ['active']).catch(() => [])
        : Promise.resolve([]),
    ]);
  } catch (err) {
    problem = describeError(err, 'view stock');
  }
  const locations = warehouses.flatMap((w) => w.locations);

  const LIST = {
    multi: {
      warehouseId: warehouses.map((w) => w.id),
      locationId: locations.map((l) => l.id),
      categoryId: categories.map((c) => c.id),
    },
    single: { onlyAvailable: ['true', 'false'] },
    rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
  } as const;
  const list = readList(params, LIST);
  const { warehouseId, locationId, categoryId } = list.multi;
  const onlyAvailable = list.single.onlyAvailable !== 'false';
  const filtersOn =
    list.q !== undefined ||
    warehouseId.length > 0 ||
    locationId.length > 0 ||
    categoryId.length > 0 ||
    !onlyAvailable;
  const showValue = hasGrant(grants, 'inventory.cost.read');

  let rows: StockRow[] | null = null;
  let total = 0;
  let window = pageWindow(list.page, list.rows);
  if (problem === null) {
    try {
      const fetchPage = () =>
        listStock(session, {
          ...(list.q !== undefined ? { q: list.q } : {}),
          warehouseId,
          locationId,
          categoryId,
          onlyAvailable,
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
      problem = describeError(err, 'view stock');
    }
  }

  return hub(
    <>
      <HubDescription>
        What is on hand in each place. Available is on hand minus reserved, in storage locations
        only.
      </HubDescription>
      <StockFilters
        warehouses={warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name }))}
        locations={locations.map((l) => ({ id: l.id, warehouseId: l.warehouseId, code: l.code }))}
        categories={categories.map((c) => ({ id: c.id, name: c.name }))}
        warehouseId={warehouseId}
        locationId={locationId}
        categoryId={categoryId}
        onlyAvailable={onlyAvailable}
        rows={list.rows !== DEFAULT_ROWS ? String(list.rows) : undefined}
      />
      {rows !== null ? <ResultCount shown={rows.length} total={total} noun="stock line" /> : null}
      {problem !== null ? (
        <Alert tone="error" role="alert" title="Stock did not load">
          {problem}
        </Alert>
      ) : rows !== null && rows.length === 0 ? (
        filtersOn ? (
          <EmptyState
            title="No stock matches"
            icon="search"
            action={
              <LinkButton href={clearFiltersHref(STOCK_PATH, params, LIST)} variant="secondary">
                Clear filters
              </LinkButton>
            }
          />
        ) : (
          <EmptyState title="No stock yet">Stock appears here once goods are received.</EmptyState>
        )
      ) : rows !== null ? (
        <>
          <Table caption="Stock on hand" minWidth={showValue ? 960 : 860}>
            <thead>
              <tr>
                <Th>Item</Th>
                <Th>Warehouse</Th>
                <Th>Location</Th>
                <Th align="end">On hand</Th>
                <Th align="end">Reserved</Th>
                <Th align="end">Available</Th>
                {showValue ? <Th align="end">Value</Th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <Row
                  key={`${row.itemId}:${row.locationId}:${row.batchId ?? ''}`}
                  row={row}
                  showValue={showValue}
                />
              ))}
            </tbody>
          </Table>
          <ListPager
            pathname={STOCK_PATH}
            current={params}
            window={window}
            total={total}
            label="Stock pages"
          />
        </>
      ) : null}
    </>,
  );
}
