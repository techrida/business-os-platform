import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  pageWindow,
  type PageWindow,
  type ProcurementReportQuery,
  type SupplyReportTable,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { SupplyReportView } from '@/components/supply/report-view';
import { Alert } from '@/components/ui/alert';
import { ResultCount } from '@/components/ui/filter-bar';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { getProcurementReport } from '@/lib/api-procurement-reports';
import { listProjects } from '@/lib/api-projects';
import { getVendor } from '@/lib/api-vendors';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { hrefWith, readList, type RawParams } from '@/lib/list-params';

import { ListPager } from '../../../invoices/_components/list-pager';
import { reportPageOf, statusLabel } from '../_lib/model';
import { ProcurementReportFilters } from './report-filters';

export const metadata: Metadata = { title: 'Procurement report · Business OS' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

type Option = { value: string; label: string };

/** One of the nine procurement reports: its filters, its table and a CSV link that keeps the filters. */
export default async function ProcurementReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ name: string }>;
  searchParams: Promise<RawParams>;
}) {
  const { name } = await params;
  const meta = reportPageOf(name);
  if (meta === undefined) notFound();

  const here = `/procurement/reports/${meta.name}`;
  const session = await requireStaffSession(here);
  const can = await getPermissionCheck(session);
  const canPickVendor = meta.vendor && can('vendor.read');

  if (!can('procurement.report.read')) {
    return (
      <Page>
        <Breadcrumb
          items={[
            { label: 'Procurement reports', href: '/procurement/reports' },
            { label: meta.title },
          ]}
        />
        <PageHeader title={meta.title} description={meta.definition} />
        <Alert tone="error" role="status">
          Your roles do not include procurement reports.
        </Alert>
      </Page>
    );
  }

  const raw = await searchParams;
  const list = readList(raw, {
    search: false,
    single: { from: DAY, to: DAY, vendorId: UUID, projectId: UUID },
    multi: { status: meta.statuses },
    rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
  });

  const queryFor = (window: PageWindow): ProcurementReportQuery => ({
    ...(list.single.from !== undefined ? { from: list.single.from } : {}),
    ...(list.single.to !== undefined ? { to: list.single.to } : {}),
    ...(meta.vendor && list.single.vendorId !== undefined
      ? { vendorId: list.single.vendorId }
      : {}),
    ...(meta.project && list.single.projectId !== undefined
      ? { projectId: list.single.projectId }
      : {}),
    ...(list.multi.status.length > 0 ? { status: list.multi.status } : {}),
    limit: window.limit,
    offset: window.offset,
  });

  let result: { table: SupplyReportTable; total: number } | null = null;
  let window = pageWindow(list.page, list.rows);
  let vendors: ComboboxOption[] | null = canPickVendor ? [] : null;
  let projects: Option[] | null = null;
  let refused = false;
  let failed = false;
  try {
    const fetchPage = () => getProcurementReport(session, meta.name, queryFor(window));
    // The vendor and project lists only feed the filters, so a failed read only hides its control.
    const selectedVendor =
      canPickVendor && list.single.vendorId !== undefined
        ? getVendor(session, list.single.vendorId)
            .then((vendor) => ({ id: vendor.id, label: vendor.legalName }))
            .catch(() => null)
        : Promise.resolve(undefined);
    const [first, vendorOption, projectPage] = await Promise.all([
      fetchPage(),
      selectedVendor,
      meta.project
        ? listProjects(session, { limit: 100 }).catch(() => null)
        : Promise.resolve(null),
    ]);
    let page = first;
    // A page number past the end (a stale link) shows the last page instead of an empty table.
    const clamped = pageWindow(list.page, list.rows, page.total);
    if (page.table.rows.length === 0 && page.total > 0 && clamped.page !== window.page) {
      window = clamped;
      page = await fetchPage();
    } else {
      window = clamped;
    }
    result = page;
    vendors = !canPickVendor
      ? null
      : list.single.vendorId === undefined
        ? []
        : vendorOption === null
          ? null
          : vendorOption === undefined
            ? []
            : [vendorOption];
    projects =
      projectPage === null
        ? null
        : projectPage.items.map((p) => ({ value: p.id, label: `${p.code} ${p.name}` }));
  } catch (err) {
    const { status } = failureOf(err);
    // The page guard above already answered a missing grant; 403 here is the API refusing the read.
    refused = status === 403;
    failed = !refused;
  }

  // The CSV takes the table's validated filters, not the raw URL: an unknown status or an ignored
  // filter would otherwise export different rows than the table shows. Paging never applies.
  const exportHref = hrefWith(`${here}/export`, raw, {
    from: list.single.from ?? null,
    to: list.single.to ?? null,
    vendorId: meta.vendor ? (list.single.vendorId ?? null) : null,
    projectId: meta.project ? (list.single.projectId ?? null) : null,
    status: list.multi.status,
    page: null,
    rows: null,
    limit: null,
    offset: null,
  });
  // Reload the same page and filters; an empty patch would drop the page number.
  const reloadHref = hrefWith(here, raw, { page: list.page > 1 ? list.page : null });

  return (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Procurement reports', href: '/procurement/reports' },
          { label: meta.title },
        ]}
      />
      <PageHeader title={meta.title} description={meta.definition} />
      <ProcurementReportFilters
        from={list.single.from}
        to={list.single.to}
        vendorId={meta.vendor ? list.single.vendorId : undefined}
        projectId={meta.project ? list.single.projectId : undefined}
        status={list.multi.status}
        vendorOptions={vendors}
        projectOptions={projects}
        statusOptions={meta.statuses.map((status) => ({
          value: status,
          label: statusLabel(status),
        }))}
        rows={list.rows !== DEFAULT_ROWS ? String(list.rows) : undefined}
      />
      {refused ? (
        <Alert tone="error" role="status">
          Your roles do not include procurement reports.
        </Alert>
      ) : failed ? (
        <Alert
          tone="error"
          role="alert"
          actions={<Link href={reloadHref}>Reload this report</Link>}
        >
          The report could not be loaded. Try again.
        </Alert>
      ) : result !== null ? (
        <>
          <ResultCount
            shown={result.table.rows.length}
            total={result.total}
            noun="row"
            plural="rows"
          />
          <SupplyReportView table={result.table} exportHref={exportHref} canSeeCost />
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
      ) : null}
    </Page>
  );
}
