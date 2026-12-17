import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ read: vi.fn(), can: vi.fn(), bank: vi.fn(), aging: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({}) }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/api-payables-aging', () => ({
  listPayablesDue: mocks.read,
  getPayablesAging: mocks.aging,
}));
vi.mock('@/lib/api-company-accounts', () => ({ listCompanyBankAccounts: mocks.bank }));
vi.mock('@/lib/api-projects', () => ({
  listProjects: () => Promise.resolve({ items: [], total: 0 }),
}));
vi.mock('../_lib/report-filters', () => ({ ReportFilters: () => null }));
vi.mock('../payment-requests/actions', () => ({ createPaymentRequestAction: vi.fn() }));
vi.mock('@/components/ui/filter-bar', () => ({ ResultCount: () => null }));
import Page from './page';

const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.can.mockImplementation((p: string) => p === 'ap.read');
  mocks.read.mockResolvedValue({
    items: [
      {
        openItemId: id,
        billId: id,
        billNumber: 'B1',
        vendor: { id, name: 'Vendor' },
        dueDate: '2026-12-05',
        currency: 'NPR',
        outstanding: '1000.00',
        requested: '300.00',
        payable: '700.00',
        projectId: null,
        onHold: false,
      },
    ],
    total: 1,
  });
  mocks.aging.mockResolvedValue({ rows: [] });
});
it('W4 filters reach the API and a reader without payables.payment.request gets no checkboxes', async () => {
  const html = renderToStaticMarkup(
    await Page({
      searchParams: Promise.resolve({ dueFrom: '2026-11-01', currency: 'NPR', vendorId: id }),
    }),
  );
  expect(mocks.read).toHaveBeenCalledWith(
    {},
    { dueFrom: '2026-11-01', currency: 'NPR', vendorId: id, limit: 25, offset: 0 },
  );
  expect(html).not.toContain('Create payment request');
  expect(html).not.toContain('role="checkbox"');
  expect(mocks.bank).not.toHaveBeenCalled();
});
it('a page past the end is clamped and fetched again', async () => {
  await Page({ searchParams: Promise.resolve({ page: '99' }) });
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(mocks.read.mock.calls[1]![1]).toMatchObject({ offset: 0 });
});
