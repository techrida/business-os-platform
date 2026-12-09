import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  STOCK_SERIAL_STATUSES,
  pageWindow,
  type StockBatchListItem,
  type StockSerialListItem,
  type StockSerialStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { TabNav } from '@/components/ui/tab-nav';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { getCatalogItem } from '@/lib/api-catalogue';
import { listStockBatches, listStockSerials } from '@/lib/api-serials';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { money, when } from '@/lib/kernel-format';
import { clearFiltersHref, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { describeError } from '../../settings/admin-errors';
import { daysFromToday, NO_STOCK_ACCESS, quantityText, SERIALS_PATH } from './_lib/model';
import { SerialsFilters } from './serials-filters';
import styles from './serials.module.css';

export const metadata: Metadata = { title: 'Serials and batches · Business OS' };
export const dynamic = 'force-dynamic';

const BATCHES_HREF = `${SERIALS_PATH}?view=batches`;
const ITEM_ID = /^[0-9a-f-]{36}$/i;
const SERIAL_LIST = {
  multi: { status: STOCK_SERIAL_STATUSES },
  single: { itemId: ITEM_ID, warrantyWithin: ['30', '60', '90'] },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;
const BATCH_LIST = {
  single: { itemId: ITEM_ID, view: ['batches'], expiringWithin: ['30', '60', '90'] },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

type Session = Awaited<ReturnType<typeof requireStaffSession>>;

function Quiet({ children }: { children: string }) {
  return <span className={styles.quiet}>{children}</span>;
}

/** The chosen item's words: from a listed row, else the item itself when the person may read the catalogue. */
async function itemLabelOf(
  session: Session,
  itemId: string | undefined,
  first: { itemCode: string; itemName: string } | undefined,
  mayReadCatalogue: boolean,
): Promise<string | undefined> {
  if (itemId === undefined) return undefined;
  if (first) return `${first.itemCode} ${first.itemName}`;
  if (!mayReadCatalogue) return 'Chosen item';
  try {
    const item = await getCatalogItem(session, itemId);
    return `${item.code} ${item.name}`;
  } catch {
    return 'Chosen item';
  }
}

function SerialRow({ s, showCost }: { s: StockSerialListItem; showCost: boolean }) {
  const place =
    s.warehouseCode !== null && s.locationCode !== null
      ? `${s.warehouseCode} ${s.locationCode}${s.batchNo !== null ? ` Batch ${s.batchNo}` : ''}`
      : null;
  return (
    <tr>
      <Th scope="row">
        <Link href={`${SERIALS_PATH}/${s.id}`}>{s.serialNo}</Link>
      </Th>
      <Td>
        <CellTitle title={s.itemCode} meta={s.itemName} />
      </Td>
      <Td nowrap>
        <StockStatusBadge kind="serial" status={s.status} />
      </Td>
      <Td>{place}</Td>
      <Td>{s.customerName}</Td>
      <Td nowrap>{s.salesOrderNumber}</Td>
      <Td>{s.projectName}</Td>
      <Td nowrap>{s.vendorWarrantyUntil !== null ? when(s.vendorWarrantyUntil, 'date') : null}</Td>
      <Td nowrap>
        {s.customerWarrantyUntil !== null ? when(s.customerWarrantyUntil, 'date') : null}
      </Td>
      {showCost ? (
        <Td align="end" nowrap>
          {s.costNpr !== undefined ? money(s.costNpr) : null}
        </Td>
      ) : null}
    </tr>
  );
}

function BatchRow({ b }: { b: StockBatchListItem }) {
  return (
    <tr>
      <Th scope="row">{b.batchNo}</Th>
      <Td>
        <CellTitle title={b.itemCode} meta={b.itemName} />
      </Td>
      <Td>{b.vendorName !== null ? <Quiet>{`From ${b.vendorName}`}</Quiet> : null}</Td>
      <Td align="end" nowrap>
        {quantityText(b.quantity)}
      </Td>
      <Td nowrap>{b.expiryOn !== null ? when(b.expiryOn, 'date') : <Quiet>No expiry</Quiet>}</Td>
    </tr>
  );
}

/** The serial list with its filters, count, table and pager. */
async function serialsView({
  session,
  params,
  showCost,
  mayReadCatalogue,
}: {
  session: Session;
  params: RawParams;
  showCost: boolean;
  mayReadCatalogue: boolean;
}) {
  const state = readList(params, SERIAL_LIST);
  const { q, page, rows } = state;
  const status = state.multi.status as StockSerialStatus[];
  const { itemId, warrantyWithin } = state.single;
  const filtersOn =
    q !== undefined || status.length > 0 || itemId !== undefined || warrantyWithin !== undefined;

  let window = pageWindow(page, rows);
  let result: { items: StockSerialListItem[]; total: number };
  try {
    const fetchPage = () =>
      listStockSerials(session, {
        q,
        itemId,
        status,
        warrantyEndsBy:
          warrantyWithin !== undefined ? daysFromToday(Number(warrantyWithin)) : undefined,
        limit: window.limit,
        offset: window.offset,
      });
    result = await fetchPage();
    // A page number past the end (a stale link) shows the last page instead of an empty table.
    const clamped = pageWindow(page, rows, result.total);
    const stale = result.items.length === 0 && result.total > 0 && clamped.page !== window.page;
    window = clamped;
    if (stale) result = await fetchPage();
  } catch (err) {
    return (
      <Alert tone="error" role="alert" title="Serial numbers did not load">
        {describeError(err, 'view serial numbers')}
      </Alert>
    );
  }
  const itemLabel = await itemLabelOf(session, itemId, result.items[0], mayReadCatalogue);

  return (
    <>
      <SerialsFilters
        view="serials"
        status={status}
        itemId={itemId}
        itemLabel={itemLabel}
        warrantyWithin={warrantyWithin}
        rows={rows !== DEFAULT_ROWS ? String(rows) : undefined}
        current={params}
      />
      <ResultCount shown={result.items.length} total={result.total} noun="serial number" />
      {result.items.length === 0 ? (
        filtersOn ? (
          <EmptyState
            title="No serial numbers match"
            icon="search"
            action={
              <LinkButton
                href={clearFiltersHref(SERIALS_PATH, params, SERIAL_LIST)}
                variant="secondary"
              >
                Clear filters
              </LinkButton>
            }
          >
            Check the spelling, or clear the filters to see every serial number.
          </EmptyState>
        ) : (
          <EmptyState title="No serial numbers yet">
            Serial numbers appear here once serial-tracked goods are received.
          </EmptyState>
        )
      ) : (
        <div className={styles.results}>
          <Table caption="Serial numbers" minWidth={showCost ? 1240 : 1140}>
            <thead>
              <tr>
                <Th>Serial</Th>
                <Th>Item</Th>
                <Th>Status</Th>
                <Th>Location</Th>
                <Th>Customer</Th>
                <Th>Order</Th>
                <Th>Project</Th>
                <Th>Vendor warranty ends</Th>
                <Th>Customer warranty ends</Th>
                {showCost ? <Th align="end">Cost</Th> : null}
              </tr>
            </thead>
            <tbody>
              {result.items.map((s) => (
                <SerialRow key={s.id} s={s} showCost={showCost} />
              ))}
            </tbody>
          </Table>
          <ListPager
            pathname={SERIALS_PATH}
            current={params}
            window={window}
            total={result.total}
            label="Serial number pages"
          />
        </div>
      )}
    </>
  );
}

/** The batch list with its filters, count, table and pager. */
async function batchesView({
  session,
  params,
  mayReadCatalogue,
}: {
  session: Session;
  params: RawParams;
  mayReadCatalogue: boolean;
}) {
  const state = readList(params, BATCH_LIST);
  const { q, page, rows } = state;
  const { itemId, expiringWithin } = state.single;
  const filtersOn = q !== undefined || itemId !== undefined || expiringWithin !== undefined;

  let window = pageWindow(page, rows);
  let result: { items: StockBatchListItem[]; total: number };
  try {
    const fetchPage = () =>
      listStockBatches(session, {
        q,
        itemId,
        expiringBefore:
          expiringWithin !== undefined ? daysFromToday(Number(expiringWithin)) : undefined,
        limit: window.limit,
        offset: window.offset,
      });
    result = await fetchPage();
    const clamped = pageWindow(page, rows, result.total);
    const stale = result.items.length === 0 && result.total > 0 && clamped.page !== window.page;
    window = clamped;
    if (stale) result = await fetchPage();
  } catch (err) {
    return (
      <Alert tone="error" role="alert" title="Batches did not load">
        {describeError(err, 'view batches')}
      </Alert>
    );
  }
  const itemLabel = await itemLabelOf(session, itemId, result.items[0], mayReadCatalogue);

  return (
    <>
      <SerialsFilters
        view="batches"
        itemId={itemId}
        itemLabel={itemLabel}
        expiringWithin={expiringWithin}
        rows={rows !== DEFAULT_ROWS ? String(rows) : undefined}
        current={params}
      />
      <ResultCount shown={result.items.length} total={result.total} noun="batch" />
      {result.items.length === 0 ? (
        filtersOn ? (
          <EmptyState
            title="No batches match"
            icon="search"
            action={
              <LinkButton
                href={clearFiltersHref(SERIALS_PATH, params, BATCH_LIST)}
                variant="secondary"
              >
                Clear filters
              </LinkButton>
            }
          >
            Check the spelling, or clear the filters to see every batch.
          </EmptyState>
        ) : (
          <EmptyState title="No batches yet">
            Batches appear here once batch-tracked goods are received.
          </EmptyState>
        )
      ) : (
        <div className={styles.results}>
          <Table caption="Batches" minWidth={760}>
            <thead>
              <tr>
                <Th>Batch</Th>
                <Th>Item</Th>
                <Th>Location</Th>
                <Th align="end">Quantity</Th>
                <Th>Expiry</Th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((b) => (
                <BatchRow key={b.id} b={b} />
              ))}
            </tbody>
          </Table>
          <ListPager
            pathname={SERIALS_PATH}
            current={params}
            window={window}
            total={result.total}
            label="Batch pages"
          />
        </div>
      )}
    </>
  );
}

export default async function SerialsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const session = await requireStaffSession(SERIALS_PATH);
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);

  if (!hasGrant(grants, 'inventory.stock.read')) {
    return (
      <HubLayout
        entryId="supply.stock"
        title="Serials and batches"
        activeHref={SERIALS_PATH}
        can={can}
      >
        <Alert
          tone="info"
          role="status"
          title={NO_STOCK_ACCESS}
          actions={<Link href="/">Back to the start page</Link>}
        >
          Ask an administrator if you need to see stock.
        </Alert>
      </HubLayout>
    );
  }

  const params = await searchParams;
  const view = params.view === 'batches' ? 'batches' : 'serials';
  const mayReadCatalogue = hasGrant(grants, 'catalogue.read');

  return (
    <HubLayout
      entryId="supply.stock"
      title="Serials and batches"
      activeHref={SERIALS_PATH}
      can={can}
    >
      <TabNav
        sticky={false}
        label="Serials and batches views"
        items={[
          { href: SERIALS_PATH, label: 'Serials' },
          { href: BATCHES_HREF, label: 'Batches' },
        ]}
        activeHref={view === 'batches' ? BATCHES_HREF : SERIALS_PATH}
      />
      <HubDescription>
        One record per serial-numbered unit, from receipt to customer, and the batches in stock.
      </HubDescription>
      {view === 'batches'
        ? await batchesView({ session, params, mayReadCatalogue })
        : await serialsView({
            session,
            params,
            showCost: hasGrant(grants, 'inventory.cost.read'),
            mayReadCatalogue,
          })}
    </HubLayout>
  );
}
