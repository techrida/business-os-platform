// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { poMoney } from '../../procurement/orders/_lib/model';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['finance'] as string[], accessToken: 'token' }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
const grants = vi.hoisted(() => ({ live: new Map<string, string>() }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants.live),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
const me = vi.hoisted((): { id: string | null } => ({
  id: '99999999-9999-4999-8999-999999999999',
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: () => Promise.resolve(me) }));
const payoutsApi = vi.hoisted(() => ({ listPayouts: vi.fn(), getPayout: vi.fn() }));
vi.mock('@/lib/api-payouts', () => payoutsApi);
const payablesApi = vi.hoisted(() => ({
  getPaymentRequest: vi.fn(),
  listPaymentRequestItems: vi.fn(),
}));
vi.mock('@/lib/api-payables', () => payablesApi);
vi.mock('@/lib/api-company-accounts', () => ({
  listCompanyBankAccounts: () => Promise.resolve([]),
}));
vi.mock('@/components/p2/crm/verification-api', () => ({ getDocument: vi.fn() }));
vi.mock('@/lib/display-settings', async (original) => ({
  ...(await original<typeof import('@/lib/display-settings')>()),
  getNumberSystems: () => Promise.resolve(undefined),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/payables/payouts',
  useSearchParams: () => new URLSearchParams(),
}));

const { default: ListPage } = await import('./page');
const { default: DetailPage } = await import('./[id]/page');
const { default: RequestPage } = await import('../payment-requests/[id]/page');

const REQUEST = '11111111-1111-4111-8111-111111111111';
const PAYOUT = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const RECORDER = '44444444-4444-4444-8444-444444444444';
const at = '2026-12-06T04:00:00.000Z';

const payout = (over: Record<string, unknown> = {}) => ({
  id: PAYOUT,
  number: null,
  seq: null,
  fiscalYear: null,
  payeeKind: 'vendor',
  vendorId: REQUEST,
  employeeId: null,
  direction: 'pay',
  paymentRequestId: REQUEST,
  method: 'bank_transfer',
  fromBankAccountId: REQUEST,
  payeeBankLast4: '6789',
  currency: 'NPR',
  amount: '400.00',
  paidOn: '2026-12-06',
  bankReference: 'NIBL-0001',
  status: 'recorded',
  recordedBy: RECORDER,
  confirmedBy: null,
  confirmedAt: null,
  soleEligibleReason: null,
  rejectionReason: null,
  reversalReason: null,
  reversedBy: null,
  reversedAt: null,
  fxRate: null,
  fxSource: null,
  fxDate: null,
  amountNpr: null,
  version: 1,
  createdAt: at,
  updatedAt: at,
  payeeName: 'Himal Supplies',
  fromAccountName: 'Operating account',
  recordedByName: 'Asha Rai',
  confirmedByName: null,
  paymentRequestNumber: 'PAY-0042',
  batchId: null,
  batchNumber: null,
  lines: [
    {
      id: PAYOUT,
      payoutId: PAYOUT,
      lineNo: 1,
      sourceKind: 'payment_request_line',
      paymentRequestLineId: LINE,
      openItemId: null,
      handoffId: null,
      taxPaymentId: null,
      amount: '400.00',
      createdAt: at,
      label: 'BILL-1',
    },
  ],
  proofDocumentIds: [],
  requestOutstanding: '600.00',
  ...over,
});

const request = {
  id: REQUEST,
  number: 'PAY-0042',
  vendorPartyId: REQUEST,
  paymentType: 'settlement',
  purchaseOrderId: null,
  currency: 'NPR',
  totalAmount: '1000.00',
  fromBankAccountId: REQUEST,
  vendorBankAccountId: REQUEST,
  bankLast4: '6789',
  status: 'partially_paid',
  requestedBy: REQUEST,
  approvalRequestId: null,
  cancelReason: null,
  closedShortAmount: null,
  closedShortReason: null,
  version: 4,
  lines: [{ id: LINE, lineNo: 1, openItemId: REQUEST, amount: '1000.00' }],
  vendorName: 'Himal Supplies',
  can: { readVendor: true, manageRequest: true, closeShort: true },
};

const parsePage = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const textOf = (html: string) => parsePage(html).body.textContent ?? '';
const buttons = (html: string) =>
  [...parsePage(html).querySelectorAll('button')].map((button) => button.textContent?.trim() ?? '');

beforeEach(() => {
  vi.clearAllMocks();
  grants.live = new Map([
    ['payables.payout.record', 'all'],
    ['payables.payout.confirm', 'all'],
    ['payables.payment.request', 'all'],
  ]);
  me.id = '99999999-9999-4999-8999-999999999999';
  payoutsApi.listPayouts.mockResolvedValue({ items: [], total: 0 });
  payoutsApi.getPayout.mockResolvedValue(payout());
  payablesApi.getPaymentRequest.mockResolvedValue(request);
  payablesApi.listPaymentRequestItems.mockResolvedValue([]);
});

describe('payouts pages', () => {
  it('W5 the list shows its title, its empty state and the no-permission notice', async () => {
    const list = textOf(
      renderToStaticMarkup(await ListPage({ searchParams: Promise.resolve({}) })),
    );
    expect(list).toContain('Payments made');
    expect(list).toContain('No payments recorded yet.');

    grants.live = new Map([['payables.payment.request', 'all']]);
    const refused = textOf(
      renderToStaticMarkup(await ListPage({ searchParams: Promise.resolve({}) })),
    );
    expect(refused).toContain('Your roles do not include payments made.');
    expect(payoutsApi.listPayouts).toHaveBeenCalledTimes(1);
  });

  it('W6 the detail shows the right actions', async () => {
    const detail = async () =>
      buttons(renderToStaticMarkup(await DetailPage({ params: Promise.resolve({ id: PAYOUT }) })));

    // A confirmer who did not record it.
    let shown = await detail();
    expect(shown).toEqual(expect.arrayContaining(['Confirm', 'Reject']));
    expect(shown).not.toContain('Withdraw');

    // The recorder, who holds only the record grant.
    grants.live = new Map([['payables.payout.record', 'all']]);
    me.id = RECORDER;
    shown = await detail();
    expect(shown).toContain('Withdraw');
    expect(shown).not.toContain('Confirm');

    // A confirmed payout.
    grants.live = new Map([['payables.payout.confirm', 'all']]);
    me.id = null;
    payoutsApi.getPayout.mockResolvedValue(
      payout({ status: 'confirmed', number: 'PV-2083-00001', version: 2 }),
    );
    shown = await detail();
    expect(shown).toContain('Reverse');
    expect(shown).not.toContain('Confirm');
  });

  it('W3 an employee payout names the employee, hides the request and links its history', async () => {
    grants.live = new Map([
      ['payables.payout.confirm', 'all'],
      ['audit.read', 'all'],
    ]);
    payoutsApi.getPayout.mockResolvedValue(
      payout({
        payeeKind: 'employee',
        vendorId: null,
        employeeId: REQUEST,
        direction: 'pay',
        paymentRequestId: null,
        paymentRequestNumber: null,
        payeeName: 'Asha Rai',
        requestOutstanding: null,
        lines: [
          {
            id: PAYOUT,
            payoutId: PAYOUT,
            lineNo: 1,
            sourceKind: 'people_handoff',
            paymentRequestLineId: null,
            openItemId: null,
            handoffId: LINE,
            taxPaymentId: null,
            amount: '400.00',
            createdAt: at,
            label: 'CLM-1',
          },
        ],
      }),
    );
    const html = renderToStaticMarkup(
      await DetailPage({ params: Promise.resolve({ id: PAYOUT }) }),
    );
    const page = parsePage(html);
    expect(page.body.textContent).toContain('Employee');
    expect(page.body.textContent).toContain('Asha Rai');
    expect(page.body.textContent).toContain('Paid to the employee');
    expect(page.body.textContent).toContain('Items paid');
    expect(page.body.textContent).not.toContain('Payment request');
    expect(page.body.textContent).not.toContain('Left to pay on the request');
    expect(
      page.querySelector(
        'a[href="/settings/audit?entityType=payouts&entityId=22222222-2222-4222-8222-222222222222"]',
      ),
    ).not.toBeNull();
  });

  it('W7 the request page shows the Payments panel', async () => {
    payoutsApi.listPayouts.mockResolvedValue({
      items: [payout({ status: 'confirmed', number: 'PV-2083-00001' })],
      total: 1,
    });
    payoutsApi.getPayout.mockResolvedValue(payout({ status: 'confirmed' }));
    const html = renderToStaticMarkup(
      await RequestPage({ params: Promise.resolve({ id: REQUEST }) }),
    );
    const page = parsePage(html);
    expect([...page.querySelectorAll('h2')].map((h2) => h2.textContent)).toContain('Payments');
    expect(page.body.textContent).toContain(
      `Paid ${poMoney('400.00', 'NPR')} of ${poMoney('1000.00', 'NPR')}`,
    );
    const headers = [...page.querySelectorAll('th')].map((th) => th.textContent?.trim());
    for (const column of ['Date', 'Reference', 'Amount', 'Status'])
      expect(headers).toContain(column);
    expect(html).toContain(`href="/payables/payouts/${PAYOUT}"`);
    expect(payoutsApi.listPayouts).toHaveBeenCalledWith(session, {
      paymentRequestId: REQUEST,
      limit: 100,
    });
  });
});
