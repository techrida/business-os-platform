import type { SupplyReportTable } from '@bos/contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { money } from '@/lib/kernel-format';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/procurement/reports/open-commitments',
  useSearchParams: () => new URLSearchParams(),
}));

const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('@/lib/session', () => ({ getSession: auth.getSession }));
// The pages gate on the live `/v1/me` grants, as Settings > Access edits them; this pins that predicate.
const held = vi.hoisted(() => ({ grants: new Set<string>() }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve((permission: string) => held.grants.has(permission)),
}));
const reports = vi.hoisted(() => ({
  getProcurementReport: vi.fn(),
  exportProcurementReportCsv: vi.fn(),
}));
vi.mock('@/lib/api-procurement-reports', () => reports);
const vendors = vi.hoisted(() => ({ getVendor: vi.fn() }));
vi.mock('@/lib/api-vendors', () => vendors);
const projects = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock('@/lib/api-projects', () => projects);

const { default: HubPage } = await import('./page');
const { default: ReportPage } = await import('./[name]/page');
const { GET } = await import('./[name]/export/route');

const session: Session = {
  id: 'session',
  sub: 'user',
  orgId: 'entity',
  orgKind: 'staff',
  roles: ['procurement'],
  accessToken: 'test-token',
  accessExp: 1,
  createdAt: 1,
  lastSeenAt: 1,
};
const VENDOR = '33333333-3333-4333-8333-333333333333';

const REPORT_NAMES = [
  'purchase-requests',
  'rfqs',
  'comparisons',
  'purchase-orders',
  'receipts',
  'bills',
  'open-commitments',
  'vendor-performance',
  'project-purchases',
] as const;

const openCommitments: SupplyReportTable = {
  name: 'open-commitments',
  title: 'Open commitments',
  columns: [
    { key: 'number', label: 'Purchase order', kind: 'link' },
    { key: 'vendor', label: 'Vendor', kind: 'text' },
    { key: 'remainingNpr', label: 'Remaining (NPR)', kind: 'money' },
  ],
  rows: [
    {
      number: 'PO-2',
      numberHref: '/procurement/orders/2',
      vendor: 'Himal Traders',
      remainingNpr: '565.00',
    },
    {
      number: 'PO-4',
      numberHref: '/procurement/orders/4',
      vendor: 'Himal Traders',
      remainingNpr: '113.00',
    },
  ],
  totals: null,
};

const htmlOf = (element: unknown) => renderToStaticMarkup(element as ReactElement);
const reportPage = async (name: string, searchParams: Record<string, string | string[]> = {}) =>
  ReportPage({ params: Promise.resolve({ name }), searchParams: Promise.resolve(searchParams) });

/** The rendered text with tags off and the same spacing/entity normalisation on both sides of a match. */
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[\s\u00a0\u202f]+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  held.grants = new Set(['procurement.report.read', 'vendor.read']);
  auth.getSession.mockResolvedValue(session);
  reports.getProcurementReport.mockResolvedValue({ table: openCommitments, total: 2 });
  reports.exportProcurementReportCsv.mockResolvedValue('\ufeff"Purchase order"\r\n');
  vendors.getVendor.mockResolvedValue({ id: VENDOR, legalName: 'Himal Traders' });
  projects.listProjects.mockResolvedValue({ items: [], total: 0 });
});

describe('the procurement reports hub', () => {
  it('lists nine reports with their sentences', async () => {
    const html = htmlOf(await HubPage());
    const text = visible(html);
    expect(html).toMatch(/<h1[^>]*>Procurement reports<\/h1>/);
    const linked = [...html.matchAll(/href="\/procurement\/reports\/([a-z-]+)"/g)].map(
      (match) => match[1],
    );
    expect(linked).toEqual([...REPORT_NAMES]);
    expect(html).toContain('href="/procurement/reports/open-commitments"');
    expect(text).toContain('Open commitments');
    expect(text).toContain('Value ordered and not yet received, by purchase order.');
  });

  it('refuses without the grant and shows no link', async () => {
    held.grants = new Set();
    const html = htmlOf(await HubPage());
    expect(visible(html)).toContain('Your roles do not include procurement reports.');
    expect(html).not.toContain('href="/procurement/reports/');
  });
});

describe('a procurement report page', () => {
  it('shows the filters, the table and the CSV link', async () => {
    const html = htmlOf(await reportPage('open-commitments'));
    const text = visible(html);
    expect(html).toMatch(/<h1[^>]*>Open commitments<\/h1>/);
    for (const label of ['From', 'To', 'Vendor', 'Project'])
      expect(html).toMatch(new RegExp(`<label[^>]*>${label}</label>`));
    expect(html).toContain('aria-label="Status"');
    expect(html).toContain('href="/procurement/reports/open-commitments/export"');
    expect(text).toContain('Export CSV');
    expect(html).toContain('<a href="/procurement/orders/2">PO-2</a>');
    expect(html).toContain('<a href="/procurement/orders/4">PO-4</a>');
    expect(text).toContain(visible(money('565.00')));
    expect(text).toContain(visible(money('113.00')));
    expect(text).toContain('2 rows');
    expect(html).not.toContain('aria-label="Report pages"');
    expect(reports.getProcurementReport).toHaveBeenCalledWith(
      session,
      'open-commitments',
      expect.objectContaining({ limit: 25, offset: 0 }),
    );

    // A typo status and a stale page stay out of the export: the CSV copies the table's filters.
    vi.clearAllMocks();
    const filtered = htmlOf(
      await reportPage('open-commitments', {
        status: ['issued', 'typo', 'partially_received'],
        page: '2',
        rows: '50',
      }),
    );
    expect(reports.getProcurementReport).toHaveBeenCalledExactlyOnceWith(
      session,
      'open-commitments',
      expect.objectContaining({
        status: ['issued', 'partially_received'],
        limit: 50,
        offset: 50,
      }),
    );
    const csvHref =
      '/procurement/reports/open-commitments/export?status=issued&amp;status=partially_received';
    expect(filtered).toContain(`href="${csvHref}"`);
    expect(filtered).not.toMatch(/[?&](?:page|rows|limit|offset)=/);

    // Following the rendered link reaches the export route with the same filters as the table.
    const exported = await GET(
      new Request(`https://workspace.example${csvHref.replaceAll('&amp;', '&')}`),
      { params: Promise.resolve({ name: 'open-commitments' }) },
    );
    expect(exported.status).toBe(200);
    expect(reports.exportProcurementReportCsv).toHaveBeenCalledExactlyOnceWith(
      session,
      'open-commitments',
      { status: ['issued', 'partially_received'] },
    );
  });

  it('loads only the selected vendor and searches the vendor filter on demand', async () => {
    const html = htmlOf(await reportPage('open-commitments', { vendorId: VENDOR }));

    expect(vendors.getVendor).toHaveBeenCalledExactlyOnceWith(session, VENDOR);
    expect(html).toContain('Search approved vendors by name or PAN');
    expect(html).toContain('Himal Traders');
    expect(html).toContain('name="vendorId"');
  });

  it('re-reads the clamped page when the requested page is past the end', async () => {
    reports.getProcurementReport
      .mockResolvedValueOnce({ table: { ...openCommitments, rows: [] }, total: 2 })
      .mockResolvedValueOnce({ table: openCommitments, total: 2 });
    const html = htmlOf(await reportPage('open-commitments', { page: '3' }));
    expect(reports.getProcurementReport).toHaveBeenCalledTimes(2);
    expect(reports.getProcurementReport).toHaveBeenNthCalledWith(
      1,
      session,
      'open-commitments',
      expect.objectContaining({ offset: 50 }),
    );
    expect(reports.getProcurementReport).toHaveBeenLastCalledWith(
      session,
      'open-commitments',
      expect.objectContaining({ offset: 0 }),
    );
    expect(html).toContain('href="/procurement/orders/2"');
    expect(visible(html)).toContain('2 rows');
  });

  it('an unknown report is not found', async () => {
    await expect(reportPage('stock')).rejects.toThrow('NOT_FOUND');
    expect(reports.getProcurementReport).not.toHaveBeenCalled();
  });
});

describe('the procurement report CSV route', () => {
  const request = (query = '') =>
    new Request(`https://workspace.example/procurement/reports/open-commitments/export?${query}`);
  const context = (name = 'open-commitments') => ({ params: Promise.resolve({ name }) });

  it('checks the grant and passes the exact filters', async () => {
    const response = await GET(request(`vendorId=${VENDOR}&status=issued`), context());
    expect(reports.exportProcurementReportCsv).toHaveBeenCalledExactlyOnceWith(
      session,
      'open-commitments',
      { vendorId: VENDOR, status: ['issued'] },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="open-commitments.csv"',
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses without the grant or an unknown report, before the export', async () => {
    held.grants = new Set();
    const denied = await GET(request(), context());
    expect(denied.status).toBe(403);
    expect(reports.exportProcurementReportCsv).not.toHaveBeenCalled();

    held.grants = new Set(['procurement.report.read']);
    const unknown = await GET(request(), context('stock'));
    expect(unknown.status).toBe(404);
    expect(reports.exportProcurementReportCsv).not.toHaveBeenCalled();
  });
});
