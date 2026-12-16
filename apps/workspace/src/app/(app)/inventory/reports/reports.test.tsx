import type { SupplyReportTable } from '@bos/contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  usePathname: () => '/inventory/reports/valuation',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const held = vi.hoisted(() => ({ grants: new Set<string>() }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve((permission: string) => held.grants.has(permission)),
}));
const bff = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  routeSession: vi.fn(),
  errorResponse: vi.fn(),
  jsonResponse: vi.fn(),
}));
vi.mock('@/lib/bff', () => bff);
const api = vi.hoisted(() => ({
  getInventoryReport: vi.fn(),
  exportInventoryReportCsv: vi.fn(),
  listWarehouses: vi.fn(),
  listCatalogCategories: vi.fn(),
}));
vi.mock('@/lib/api-inventory-reports', () => ({
  getInventoryReport: api.getInventoryReport,
  exportInventoryReportCsv: api.exportInventoryReportCsv,
}));
vi.mock('@/lib/api-warehouses', () => ({ listWarehouses: api.listWarehouses }));
vi.mock('@/lib/api-catalogue', () => ({ listCatalogCategories: api.listCatalogCategories }));
const view = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('@/components/supply/report-view', () => ({
  SupplyReportView: (props: { exportHref: string; canSeeCost: boolean }) => {
    view.render(props);
    return <a href={props.exportHref}>Export CSV</a>;
  },
}));

const { default: HubPage } = await import('./page');
const { default: ReportPage } = await import('./[name]/page');
const { GET } = await import('./[name]/export/route');

const session: Session = {
  id: 'session',
  sub: 'user',
  orgId: 'entity',
  orgKind: 'staff',
  roles: ['finance'],
  accessToken: 'test-token',
  accessExp: 1,
  createdAt: 1,
  lastSeenAt: 1,
};
const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const CATEGORY = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';
const REPORT_NAMES = [
  'valuation',
  'movements',
  'serials',
  'batches',
  'deliveries',
  'returns',
  'warranty',
  'counts',
  'reorder',
] as const;

const valuation: SupplyReportTable = {
  name: 'valuation',
  title: 'Stock valuation',
  columns: [
    { key: 'item', label: 'Item', kind: 'link' },
    { key: 'quantity', label: 'Quantity', kind: 'quantity' },
    { key: 'valueNpr', label: 'Value (NPR)', kind: 'money' },
  ],
  rows: [
    { item: 'CAB', itemHref: '/inventory/items/1', quantity: '1', valueNpr: '100.00' },
    { item: 'PHN', itemHref: '/inventory/items/2', quantity: '1', valueNpr: '500.00' },
  ],
  totals: null,
};
const htmlOf = (element: unknown) => renderToStaticMarkup(element as ReactElement);
const reportPage = async (name: string, searchParams: Record<string, string | string[]> = {}) =>
  ReportPage({ params: Promise.resolve({ name }), searchParams: Promise.resolve(searchParams) });
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[\s\u00a0\u202f]+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  held.grants = new Set(['inventory.report.read', 'inventory.stock.read']);
  bff.requireStaffSession.mockResolvedValue(session);
  bff.routeSession.mockResolvedValue(session);
  bff.jsonResponse.mockImplementation((body: unknown, status: number) =>
    Response.json(body, { status }),
  );
  bff.errorResponse.mockImplementation(() =>
    Response.json({ error: { message: 'error' } }, { status: 500 }),
  );
  api.getInventoryReport.mockResolvedValue({ table: valuation, total: 2 });
  api.exportInventoryReportCsv.mockResolvedValue('\ufeff"Item"\r\n');
  api.listWarehouses.mockResolvedValue([
    { id: W1, code: 'MAIN', name: 'Main store' },
    { id: W2, code: 'SECOND', name: 'Second store' },
  ]);
  api.listCatalogCategories.mockResolvedValue([{ id: CATEGORY, code: 'HW', name: 'Hardware' }]);
});

describe('the inventory reports hub', () => {
  it('lists nine reports with their sentences', async () => {
    const html = htmlOf(await HubPage());
    const text = visible(html);
    expect(html).toMatch(/<h1[^>]*>Inventory reports<\/h1>/);
    const linked = [...html.matchAll(/href="\/inventory\/reports\/([a-z-]+)"/g)].map(
      (match) => match[1],
    );
    expect(linked).toEqual([...REPORT_NAMES]);
    expect(html).toContain('href="/inventory/reports/warranty"');
    expect(text).toContain('Delivered units whose customer or vendor warranty ends soon.');
  });

  it('refuses without the grant and shows no report links', async () => {
    held.grants = new Set();
    const html = htmlOf(await HubPage());
    expect(visible(html)).toContain('Your roles do not include inventory reports.');
    expect(html).not.toContain('href="/inventory/reports/');
  });
});

describe('an inventory report page', () => {
  it('shows valuation filters, the table and the CSV link without cost permission', async () => {
    held.grants = new Set(['inventory.report.read', 'catalogue.read']);
    const html = htmlOf(await reportPage('valuation'));
    expect(html).toMatch(/<h1[^>]*>Stock valuation<\/h1>/);
    for (const label of ['As of', 'Item']) {
      expect(html).toMatch(new RegExp(`<label[^>]*>${label}</label>`));
    }
    expect(html).toContain('aria-label="Warehouse"');
    expect(html).toContain('aria-label="Category"');
    expect(html).not.toMatch(/<label[^>]*>From<\/label>/);
    expect(html).toContain('href="/inventory/reports/valuation/export"');
    expect(visible(html)).toContain('Export CSV');
    expect(view.render).toHaveBeenCalledWith({
      table: valuation,
      exportHref: '/inventory/reports/valuation/export',
      canSeeCost: false,
    });
    expect(api.getInventoryReport).toHaveBeenCalledWith(
      session,
      'valuation',
      expect.objectContaining({ limit: 25, offset: 0 }),
    );
    expect(api.listWarehouses).toHaveBeenCalledWith(session, { status: ['active'] });
    expect(api.listCatalogCategories).toHaveBeenCalledWith(session, ['active']);
  });

  it('shows the warranty window and not-found for an unknown report', async () => {
    const html = htmlOf(await reportPage('warranty'));
    expect(html).toMatch(/<label[^>]*>Ending within \(days\)<\/label>/);
    expect(html).not.toMatch(/<label[^>]*>Warehouse<\/label>/);
    await expect(reportPage('stock')).rejects.toThrow('NOT_FOUND');
    expect(api.getInventoryReport).toHaveBeenCalledExactlyOnceWith(
      session,
      'warranty',
      expect.objectContaining({ limit: 25, offset: 0 }),
    );
  });
});

describe('the inventory report CSV route', () => {
  it('checks permission and passes repeated warehouse filters', async () => {
    const request = new Request(
      `https://workspace.example/inventory/reports/movements/export?warehouseId=${W1}&warehouseId=${W2}&from=2026-11-01`,
    );
    const response = await GET(request, { params: Promise.resolve({ name: 'movements' }) });
    expect(api.exportInventoryReportCsv).toHaveBeenCalledExactlyOnceWith(session, 'movements', {
      warehouseId: [W1, W2],
      from: '2026-11-01',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="movements.csv"',
    );

    held.grants = new Set();
    const denied = await GET(request, { params: Promise.resolve({ name: 'movements' }) });
    expect(denied.status).toBe(403);
    expect(api.exportInventoryReportCsv).toHaveBeenCalledTimes(1);
  });
});
