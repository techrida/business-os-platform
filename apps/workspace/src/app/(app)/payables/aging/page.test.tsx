// The payables aging page (P7 unit F12, tests W1 to W3): the hub it sits in, the server strings it shows, the five
// band labels, and a role without ap.read that never reaches the API.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const VENDOR_ID = '11111111-1111-4111-8111-111111111111';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPayablesAging: vi.fn(),
  getMe: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
// The live grants come from GET /v1/me; when it fails the page falls back to the role defaults.
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMe: mocks.getMe,
}));
vi.mock('@/lib/api-payables-aging', () => ({ getPayablesAging: mocks.getPayablesAging }));

const { default: PayablesAgingPage } = await import('./page');

const ZERO = {
  current: '0.00',
  d1_30: '0.00',
  d31_60: '0.00',
  d61_90: '0.00',
  d91_plus: '0.00',
};

const report = {
  asOf: '2026-12-05',
  rows: [
    {
      vendor: { id: VENDOR_ID, name: 'A Co' },
      currency: 'NPR',
      buckets: { ...ZERO, current: '600.00' },
      totalOpen: '600.00',
      advances: '0.00',
      totalOpenNpr: '600.00',
    },
  ],
  totalsNpr: { ...ZERO, current: '600.00' },
};

async function render(params: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await PayablesAgingPage({ searchParams: Promise.resolve(params) }),
  );
}

/** The live grants `/v1/me` reports, each at `all`. */
const liveGrants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['finance'] });
  mocks.getMe.mockResolvedValue(liveGrants('ap.read'));
  mocks.getPayablesAging.mockResolvedValue(report);
});

describe('payables aging page', () => {
  it('W1 the page sits in the Payments hub and shows the server strings', async () => {
    const html = await render();
    expect(html).toMatch(/<h1[^>]*>Payables aging<\/h1>/);
    // The Payments hub's tab strip, drawn by HubLayout from the registry: both this unit's tabs are ready.
    expect(html).toContain('aria-label="Payables aging"');
    expect(html).toContain('Due for payment');
    expect(html).toMatch(/<a[^>]*href="\/payables\/aging"[^>]*>Payables aging<\/a>/);
    expect(html).toMatch(new RegExp(`href="/payables/vendors/${VENDOR_ID}"`));
    expect(html).toContain('NPR 600.00');
    expect(mocks.getPayablesAging).toHaveBeenCalledTimes(1);
  });

  it('W2 bucket columns use the payables aging labels', async () => {
    const html = await render();
    for (const label of [
      'Not yet due',
      '1 to 30 days',
      '31 to 60 days',
      '61 to 90 days',
      'Over 90 days',
    ])
      expect(html).toContain(label);
    expect(html).toContain('Total open in NPR');
  });

  it('W3 without ap.read nothing is fetched', async () => {
    mocks.getMe.mockResolvedValue(liveGrants('payables.payment.request'));
    const html = await render();
    expect(html).toContain('Your roles do not include payables aging');
    expect(mocks.getPayablesAging).not.toHaveBeenCalled();
  });
});
