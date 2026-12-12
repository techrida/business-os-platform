// The aging CSV export (P7 unit F12, test W8): it needs ap.read and asks the API with export=1, so the audit row is
// written once for the download.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
const api = vi.hoisted(() => ({ getPayablesAging: vi.fn() }));
vi.mock('@/lib/session', () => auth);
// GET /v1/me for an unedited role answers the role's default grants; a test sets `live` for an edited one.
const grants = vi.hoisted(() => ({ live: undefined as Map<string, string> | undefined }));
vi.mock('@/lib/grants', async () => {
  const { DEFAULT_ROLE_PERMISSIONS } = await import('@bos/contracts');
  return {
    getGrants: (s: { roles: string[] }) =>
      Promise.resolve(
        grants.live ??
          new Map(
            s.roles.flatMap((r) =>
              Object.entries(DEFAULT_ROLE_PERMISSIONS[r as keyof typeof DEFAULT_ROLE_PERMISSIONS]),
            ),
          ),
      ),
    hasGrant: (g: Map<string, string>, p: string) => g.has(p),
  };
});
vi.mock('@/lib/api-payables-aging', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-payables-aging')>()),
  ...api,
}));

const { GET } = await import('./route');
const session = {
  id: 'session',
  sub: 'user',
  orgId: 'entity',
  orgKind: 'staff',
  roles: ['accountant'],
  accessToken: 'test-token',
  accessExp: 1,
  createdAt: 1,
  lastSeenAt: 1,
};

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
      vendor: { id: '11111111-1111-4111-8111-111111111111', name: 'Himal Traders' },
      currency: 'NPR' as const,
      buckets: { ...ZERO, d1_30: '600.00' },
      totalOpen: '600.00',
      advances: '0.00',
      totalOpenNpr: '600.00',
    },
  ],
  totalsNpr: { ...ZERO, d1_30: '600.00' },
};
const request = (query = '') =>
  new Request(`https://workspace.example/payables/aging/export?${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  grants.live = undefined;
  auth.getSession.mockResolvedValue(session);
  api.getPayablesAging.mockResolvedValue(report);
});

it('W8 the aging export needs ap.read and asks the API with export=1', async () => {
  // A role whose saved grants lack ap.read: refused before the API is asked.
  grants.live = new Map([['payables.payment.request', 'all']]);
  const refused = await GET(request());
  expect(refused.status).toBe(403);
  expect(api.getPayablesAging).not.toHaveBeenCalled();

  grants.live = new Map([['ap.read', 'all']]);
  const response = await GET(request('asOf=2026-12-05'));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/csv');
  expect(response.headers.get('content-disposition')).toContain('payables-aging-2026-12-05.csv');
  expect(api.getPayablesAging).toHaveBeenCalledWith(expect.anything(), {
    asOf: '2026-12-05',
    export: '1',
  });
  const text = await response.text();
  expect(text).toContain(
    'Vendor","Currency","Not yet due","1 to 30 days","31 to 60 days","61 to 90 days","Over 90 days","Total open","Advances","Total open in NPR"',
  );
  expect(text).toContain('Himal Traders');
  expect(text).toContain('Total in NPR');
});
