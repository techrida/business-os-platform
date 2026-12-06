// The chart of accounts CSV (P7 unit F04, test W4).
import type { GlAccountDto } from '@bos/contracts';
import { beforeEach, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
const api = vi.hoisted(() => ({ listGlAccounts: vi.fn() }));
vi.mock('@/lib/session', () => auth);
// GET /v1/me for an unedited role answers the role's default grants.
vi.mock('@/lib/grants', async () => {
  const { DEFAULT_ROLE_PERMISSIONS } = await import('@bos/contracts');
  return {
    getGrants: (s: { roles: string[] }) =>
      Promise.resolve(
        new Map(
          s.roles.flatMap((r) =>
            Object.entries(DEFAULT_ROLE_PERMISSIONS[r as keyof typeof DEFAULT_ROLE_PERMISSIONS]),
          ),
        ),
      ),
    hasGrant: (g: Map<string, string>, p: string) => g.has(p),
  };
});
vi.mock('@/lib/api-gl', () => api);

const { GET } = await import('./route');
const session: Session = {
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

const HEADING = '11111111-1111-4111-8111-111111111111';
const base: GlAccountDto = {
  id: HEADING,
  code: '1000',
  name: 'Cash and bank',
  type: 'asset',
  parentId: null,
  isPostable: false,
  isControl: false,
  normalSide: 'debit',
  currency: null,
  cashFlowTag: null,
  effectiveFrom: '2000-01-01',
  effectiveTo: null,
  status: 'active',
  retiredAt: null,
  isExample: true,
  signoffId: null,
  version: 1,
  createdAt: '2026-12-06T00:00:00.000Z',
  updatedAt: '2026-12-06T00:00:00.000Z',
  depth: 0,
  hasLines: false,
  roles: [],
  balanceNpr: '1500.50',
};
const accounts: GlAccountDto[] = [
  base,
  {
    ...base,
    id: '22222222-2222-4222-8222-222222222222',
    code: '1110',
    name: 'Cash in USD',
    parentId: HEADING,
    isPostable: true,
    currency: 'USD',
    status: 'retired',
    isExample: false,
    depth: 1,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  auth.getSession.mockResolvedValue(session);
  api.listGlAccounts.mockResolvedValue(accounts);
});

it('answers a CSV of the chart and 403 without the read grant', async () => {
  const response = await GET();
  expect(api.listGlAccounts).toHaveBeenCalledExactlyOnceWith(session, { export: '1' });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-disposition')).toBe(
    'attachment; filename="chart-of-accounts.csv"',
  );
  expect(response.headers.get('cache-control')).toBe('no-store');
  const text = new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()).slice(3));
  expect(text).toBe(
    '"Code","Name","Type","Parent code","Postable","Control","Currency","Status","Example","Balance (NPR)"\r\n' +
      '"1000","Cash and bank","Asset","","No","No","NPR","Active","Yes","1500.50"\r\n' +
      '"1110","Cash in USD","Asset","1000","Yes","No","USD","Retired","No","1500.50"\r\n',
  );

  vi.clearAllMocks();
  auth.getSession.mockResolvedValue({ ...session, roles: ['warehouse'] });
  const refused = await GET();
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({
    error: { message: 'Your roles do not include the chart of accounts.' },
  });
  expect(api.listGlAccounts).not.toHaveBeenCalled();
});
