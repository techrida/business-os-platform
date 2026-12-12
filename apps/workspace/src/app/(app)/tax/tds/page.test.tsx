// @vitest-environment jsdom
import type { TdsRegisterDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// F20: Tax > TDS shows the deducted and withheld registers for a period, with the API's totals and an export link,
// to a person whose live grants hold tax.register.read.

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['accountant'] as string[], accessToken: 't' }));
const guard = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => guard);
const grants = vi.hoisted(() => ({ held: new Set<string>(['tax.register.read']) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map([...grants.held].map((p) => [p, 'all']))),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve((p: string) => grants.held.has(p)),
}));
const api = vi.hoisted(() => ({ getTdsRegister: vi.fn() }));
vi.mock('@/lib/api-tax', () => api);

const { default: TdsRegistersPage } = await import('./page');

const BILL = '11111111-1111-4111-8111-111111111111';
const RECEIPT = '22222222-2222-4222-8222-222222222222';
const period = { from: '2026-11-01', to: '2026-11-30' };
const deducted: TdsRegisterDto = {
  ...period,
  rows: [
    {
      date: '2026-11-09',
      party: { id: BILL, name: 'Himal Traders' },
      pan: '123456789',
      documentNumber: 'BILL-2083-0001',
      withholdingCode: 'TDS_SERVICE',
      ratePercent: '1.5',
      baseNpr: '10000.00',
      tdsNpr: '150.00',
      paidNpr: '0.00',
      sourceType: 'vendor_bill',
      sourceId: BILL,
    },
  ],
  // Deliberately different from the row: the totals must come from the API.
  totalBaseNpr: '17000.00',
  totalTdsNpr: '230.00',
  reviewed: true,
};
const withheld: TdsRegisterDto = {
  ...deducted,
  rows: [
    {
      date: '2026-11-12',
      party: { id: RECEIPT, name: 'Everest Hotels' },
      pan: null,
      documentNumber: 'RCPT-2083-0004',
      withholdingCode: '',
      ratePercent: '',
      baseNpr: '1000.00',
      tdsNpr: '10.00',
      paidNpr: '0.00',
      sourceType: 'payment',
      sourceId: RECEIPT,
    },
  ],
};

type Params = { register?: string | string[]; from?: string | string[]; to?: string | string[] };
const render = async (params: Params = period) =>
  renderToStaticMarkup(await TdsRegistersPage({ searchParams: Promise.resolve(params) }));
/** The column headers' text, read through the DOM. */
const headers = (html: string) =>
  [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('thead th')].map(
    (th) => th.textContent,
  );

beforeEach(() => {
  vi.clearAllMocks();
  grants.held = new Set(['tax.register.read']);
  guard.requireStaffSession.mockResolvedValue(session);
  api.getTdsRegister.mockResolvedValue(deducted);
});

describe('the TDS registers page', () => {
  it('shows the deducted register with its totals and an export link', async () => {
    const html = await render();
    expect(guard.requireStaffSession).toHaveBeenCalledWith('/tax/tds');
    expect(api.getTdsRegister).toHaveBeenCalledExactlyOnceWith(session, 'deducted', period);
    expect(html).toMatch(/<h1[^>]*>TDS registers<\/h1>/);
    expect(headers(html)).toEqual(['Vendor', 'PAN', 'Bill', 'Code', 'Base', 'TDS', 'Deposited']);
    expect(html).toContain('Himal Traders');
    expect(html).toContain(`/payables/bills/${BILL}`);
    expect(html).toContain('TDS_SERVICE (1.5%)');
    const totals = html.match(/<tfoot>[\s\S]*?<\/tfoot>/)?.[0];
    expect(totals).toContain('Total');
    expect(totals).toContain('17,000.00');
    expect(totals).toContain('230.00');
    expect(html).toContain(
      '/tax/tds/export?register=deducted&amp;from=2026-11-01&amp;to=2026-11-30',
    );
    expect(html).toContain('Export CSV');
  });

  it('switches to the withheld register from the tab', async () => {
    api.getTdsRegister.mockResolvedValue(withheld);
    const html = await render({ register: 'withheld', ...period });
    expect(api.getTdsRegister).toHaveBeenCalledExactlyOnceWith(session, 'withheld', period);
    expect(headers(html)).toEqual([
      'Customer',
      'PAN',
      'Receipt',
      'Code',
      'Base',
      'TDS',
      'Deposited',
    ]);
    expect(html).toMatch(/aria-current="page"[^>]*>Withheld by customers</);
    expect(html).toContain(
      '/tax/tds/export?register=withheld&amp;from=2026-11-01&amp;to=2026-11-30',
    );

    vi.clearAllMocks();
    const blank = await render({ register: 'withheld' });
    expect(blank).toContain('href="/tax/tds?register=deducted"');
    expect(blank).toContain('href="/tax/tds?register=withheld"');
    expect(blank).not.toContain('Choose the start date.');
    expect(blank).not.toContain('Choose valid start and end dates');
    expect(blank).toContain('Choose a period.');
    expect(api.getTdsRegister).not.toHaveBeenCalled();
  });

  it('shows the not-reviewed banner and the no-access state', async () => {
    api.getTdsRegister.mockResolvedValue({ ...deducted, reviewed: false });
    expect(await render()).toContain('Not reviewed by an accountant');

    vi.clearAllMocks();
    grants.held = new Set(['payables.bill.read']);
    const html = await render();
    expect(html).toContain('Your roles do not include the TDS registers.');
    expect(api.getTdsRegister).not.toHaveBeenCalled();
  });
});
