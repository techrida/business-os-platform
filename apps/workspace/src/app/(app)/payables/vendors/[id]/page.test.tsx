// The vendor statement page (P7 unit F12, test W6): one panel per currency with the opening balance, the lines with
// their kind, the closing balance and the vendor's open advances.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const VENDOR_ID = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getVendorStatement: vi.fn(),
  getMe: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMe: mocks.getMe,
}));
vi.mock('@/lib/api-payables-aging', () => ({ getVendorStatement: mocks.getVendorStatement }));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

const { default: VendorStatementPage } = await import('./page');

const statement = {
  vendor: { id: VENDOR_ID, name: 'A Co' },
  from: '2026-11-01',
  to: '2026-12-05',
  currency: 'NPR' as const,
  opening: '1000.00',
  closing: '600.00',
  advanceBalance: '0.00',
  lines: [
    {
      date: '2026-11-05',
      kind: 'payment' as const,
      number: 'PV-1',
      debit: '400.00',
      credit: '0.00',
      balance: '600.00',
    },
  ],
};

async function render(params: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await VendorStatementPage({
      params: Promise.resolve({ id: VENDOR_ID }),
      searchParams: Promise.resolve({
        from: '2026-11-01',
        to: '2026-12-05',
        ...params,
      }),
    }),
  );
}

const liveGrants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['finance'] });
  mocks.getMe.mockResolvedValue(liveGrants('ap.read'));
  mocks.getVendorStatement.mockResolvedValue([statement]);
});

describe('vendor statement page', () => {
  it('W6 the statement shows opening, lines, closing and advance balance per currency', async () => {
    const html = await render();
    expect(html).toContain('Statement in NPR');
    expect(html).toContain('Opening balance');
    expect(html).toContain('Closing balance');
    expect(html).toContain('Advance balance');
    expect(html).toContain('Payment');
    expect(html).toContain('PV-1');
    expect(html).toContain('NPR 600.00');
    expect(mocks.getVendorStatement).toHaveBeenCalledWith(expect.anything(), VENDOR_ID, {
      from: '2026-11-01',
      to: '2026-12-05',
    });
  });
});
