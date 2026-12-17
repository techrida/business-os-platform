import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  pageWindow,
  type InventoryReportQuery,
  type SupplyReportTable,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { SupplyReportView } from '@/components/supply/report-view';
import { Alert } from '@/components/ui/alert';
import { ResultCount } from '@/components/ui/filter-bar';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { listCatalogCategories } from '@/lib/api-catalogue';
import { getInventoryReport } from '@/lib/api-inventory-reports';
import { apiMessageOf, failureOf } from '@/lib/api-kernel';
import { listWarehouses } from '@/lib/api-warehouses';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { MultiSelectOption } from '@/components/ui/multi-select';
import { hrefWith, readList, type RawParams } from '@/lib/list-params';

import { ListPager } from '../../../invoices/_components/list-pager';
import { reportPageOf } from '../_lib/model';
import { InventoryReportFilters } from './report-filters';

export const metadata: Metadata = { title: 'Inventory report · Business OS' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export default async function InventoryReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ name: string }>;
  searchParams: Promise<RawParams>;
}) {
  const { name } = await params;
  const meta = reportPageOf(name);
  if (meta === undefined) notFound();

  const here = `/inventory/reports/${meta.name}`;
  const session = await requireStaffSession(here);
  const can = await getPermissionCheck(session);
  if (!can('inventory.report.read')) {
    return (
      <Page>
        <Breadcrumb
          items={[
            { label: 'Inventory reports', href: '/inventory/reports' },
            { label: meta.title },
          ]}
        />
        <PageHeader title={meta.title} description={meta.definition} />
        <Alert tone="error" role="status">
          Your roles do not include inventory reports.
        </Alert>
      </Page>
    );
  }

  const raw = await searchParams;
  let warehouses: Awaited<ReturnType<typeof listWarehouses>> | null = null;
  let categories: Awaited<ReturnType<typeof listCatalogCategories>> | null = null;
  const [warehouseResult, categoryResult] = await Promise.all([
    meta.filters.warehouse
      ? listWarehouses(session, { status: ['active'] }).catch(() => null)
      : Promise.resolve(null),
    meta.filters.category && can('catalogue.read')
      ? listCatalogCategories(session, ['active']).catch(() => null)
      : Promise.resolve(null),
  ]);
  warehouses = warehouseResult;
  categories = categoryResult;

  const warehouseOptions: MultiSelectOption[] | null =
    warehouses === null
      ? null
      : warehouses.map((warehouse) => ({
          value: warehouse.id,
          label: `${warehouse.code} ${warehouse.name}`,
        }));
  const categoryOptions: MultiSelectOption[] | null =
    categories === null
      ? null
      : categories.map((category) => ({
          value: category.id,
          label: `${category.code} ${category.name}`,
        }));
  const list = readList(raw, {
    search: false,
    single: { asOf: DAY, from: DAY, to: DAY, itemId: UUID, withinDays: /^\d{1,3}$/ },
    multi: {
      warehouseId: warehouses?.map((warehouse) => warehouse.id) ?? [],
      categoryId: categories?.map((category) => category.id) ?? [],
    },
    rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
  });

  let window = pageWindow(list.page, list.rows);
  let result: { table: SupplyReportTable; total: number } | null = null;
  let refused = false;
  let failureMessage = 'The report could not be loaded. Try again.';
  const queryFor = (pageWindow: typeof window): InventoryReportQuery => ({
    ...(meta.filters.asOf && list.single.asOf !== undefined ? { asOf: list.single.asOf } : {}),
    ...(meta.filters.dates && list.single.from !== undefined ? { from: list.single.from } : {}),
    ...(meta.filters.dates && list.single.to !== undefined ? { to: list.single.to } : {}),
    ...(meta.filters.warehouse && list.multi.warehouseId.length > 0
      ? { warehouseId: list.multi.warehouseId }
      : {}),
    ...(meta.filters.category && list.multi.categoryId.length > 0
      ? { categoryId: list.multi.categoryId }
      : {}),
    ...(meta.filters.item && list.single.itemId !== undefined
      ? { itemId: list.single.itemId }
      : {}),
    ...(meta.filters.withinDays && list.single.withinDays !== undefined
      ? { withinDays: Number(list.single.withinDays) }
      : {}),
    limit: pageWindow.limit,
    offset: pageWindow.offset,
  });

  try {
    const fetchPage = () => getInventoryReport(session, meta.name, queryFor(window));
    let page = await fetchPage();
    const clamped = pageWindow(list.page, list.rows, page.total);
    if (page.table.rows.length === 0 && page.total > 0 && clamped.page !== window.page) {
      window = clamped;
      page = await fetchPage();
    } else {
      window = clamped;
    }
    result = page;
  } catch (err) {
    refused = failureOf(err).status === 403;
    const apiMessage = apiMessageOf(err);
    if (failureOf(err).status === 400 && apiMessage) failureMessage = apiMessage;
  }

  const exportHref = hrefWith(`${here}/export`, raw, {
    asOf: meta.filters.asOf ? (list.single.asOf ?? null) : null,
    from: meta.filters.dates ? (list.single.from ?? null) : null,
    to: meta.filters.dates ? (list.single.to ?? null) : null,
    warehouseId: meta.filters.warehouse ? list.multi.warehouseId : null,
    categoryId: meta.filters.category ? list.multi.categoryId : null,
    itemId: meta.filters.item ? (list.single.itemId ?? null) : null,
    withinDays:
      meta.filters.withinDays && list.single.withinDays !== undefined
        ? list.single.withinDays
        : null,
    page: null,
    rows: null,
  });

  return (
    <Page>
      <Breadcrumb
        items={[{ label: 'Inventory reports', href: '/inventory/reports' }, { label: meta.title }]}
      />
      <PageHeader title={meta.title} description={meta.definition} />
      <InventoryReportFilters
        filters={meta.filters}
        asOf={list.single.asOf}
        from={list.single.from}
        to={list.single.to}
        warehouseId={list.multi.warehouseId}
        categoryId={list.multi.categoryId}
        itemId={list.single.itemId}
        withinDays={list.single.withinDays}
        warehouseOptions={warehouseOptions}
        categoryOptions={categoryOptions}
        rows={list.rows !== DEFAULT_ROWS ? String(list.rows) : undefined}
      />
      {refused ? (
        <Alert tone="error" role="status">
          Your roles do not include inventory reports.
        </Alert>
      ) : result === null ? (
        <Alert tone="error" role="alert" actions={<Link href={here}>Reload this report</Link>}>
          {failureMessage}
        </Alert>
      ) : (
        <>
          <ResultCount
            shown={result.table.rows.length}
            total={result.total}
            noun="row"
            plural="rows"
          />
          <SupplyReportView
            table={result.table}
            exportHref={exportHref}
            canSeeCost={can('inventory.cost.read')}
          />
          {result.total > window.limit ? (
            <ListPager
              pathname={here}
              current={raw}
              window={window}
              total={result.total}
              label="Report pages"
            />
          ) : null}
        </>
      )}
    </Page>
  );
}
