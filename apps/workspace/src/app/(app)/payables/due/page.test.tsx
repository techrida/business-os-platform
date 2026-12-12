// The due list page (P7 unit F12, test W4): the URL filters reach the API, and a reader without
// payables.payment.request sees no way to build a request.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const VENDOR_ID = '11111111-1111-4111-8111-111111111111';
const BILL_ID = '33333333-3333-4333-8333-333333333333';
const ITEM_ID = '44444444-4444-4444-8444-444444444444';

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  listPayablesDue: vi.fn(),
  getPayablesAging: vi.fn(),
  listCompanyBankAccounts: vi.fn(),
  listProjects: vi.fn(),
  getMe: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMe: mocks.getMe,
}));
vi.mock('@/lib/api-payables-aging', () => ({
  listPayablesDue: mocks.listPayablesDue,
  getPayablesAging: mocks.getPayablesAging,
}));
vi.mock('@/lib/api-company-accounts', () => ({
  listCompanyBankAccounts: mocks.listCompanyBankAccounts,
}));
vi.mock('@/lib/api-projects', () => ({ listProjects: mocks.listProjects }));

const { default: DueForPaymentPage } = await import('./page');

const ZERO = {
  current: '0.00',
  d1_30: '0.00',
  d31_60: '0.00',
  d61_90: '0.00',
  d91_plus: '0.00',
};

const dueRow = {
  openItemId: ITEM_ID,
  billId: BILL_ID,
  billNumber: 'BILL-1',
  vendor: { id: VENDOR_ID, name: 'A Co' },
  dueDate: '2026-11-20',
  currency: 'NPR',
  outstanding: '1000.00',
  requested: '0.00',
  payable: '1000.00',
  projectId: null,
  onHold: false,
};

async function render(params: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await DueForPaymentPage({ searchParams: Promise.resolve(params) }),
  );
}

const liveGrants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['finance'] });
  mocks.getMe.mockResolvedValue(liveGrants('ap.read'));
  mocks.listPayablesDue.mockResolvedValue({ items: [dueRow], total: 1 });
  mocks.getPayablesAging.mockResolvedValue({
    asOf: '2026-12-05',
    rows: [
      {
        vendor: { id: VENDOR_ID, name: 'A Co' },
        currency: 'NPR',
        buckets: ZERO,
        totalOpen: '1000.00',
        advances: '0.00',
        totalOpenNpr: '1000.00',
      },
    ],
    totalsNpr: ZERO,
  });
  mocks.listCompanyBankAccounts.mockResolvedValue([]);
  mocks.listProjects.mockResolvedValue({ items: [], total: 0 });
});

describe('due for payment page', () => {
  it('W4 filters reach the API and a reader without payables.payment.request gets no checkboxes', async () => {
    const html = await render({
      dueFrom: '2026-11-01',
      currency: 'NPR',
      vendorId: VENDOR_ID,
    });
    expect(mocks.listPayablesDue).toHaveBeenCalledWith(expect.anything(), {
      dueFrom: '2026-11-01',
      currency: 'NPR',
      vendorId: VENDOR_ID,
      limit: 25,
      offset: 0,
    });
    expect(html).toContain('BILL-1');
    expect(html).not.toContain('Create payment request');
    expect(html).not.toContain('Select bill');
  });
});
