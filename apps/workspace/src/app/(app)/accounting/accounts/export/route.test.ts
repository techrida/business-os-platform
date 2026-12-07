import { beforeEach, expect, it, vi } from 'vitest';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
const api = vi.hoisted(() => ({ listGlAccounts: vi.fn() }));
const grants = vi.hoisted(() => ({ live: new Map<string, string>() }));
vi.mock('@/lib/session', () => auth);
vi.mock('@/lib/api-gl', () => api);
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants.live),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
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
beforeEach(() => {
  vi.clearAllMocks();
  auth.getSession.mockResolvedValue(session);
  grants.live = new Map([['gl.account.read', 'all']]);
  api.listGlAccounts.mockResolvedValue([
    {
      id: 'heading',
      code: '1000',
      name: 'Assets',
      type: 'asset',
      parentId: null,
      isPostable: false,
      isControl: false,
      currency: null,
      status: 'active',
      isExample: true,
      balanceNpr: '12.00',
    },
    {
      id: 'account',
      code: '1010',
      name: 'Bank',
      type: 'asset',
      parentId: 'heading',
      isPostable: true,
      isControl: true,
      currency: null,
      status: 'active',
      isExample: true,
      balanceNpr: '12.00',
    },
  ]);
});
it('answers a CSV of the chart', async () => {
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('content-disposition')).toBe(
    'attachment; filename="chart-of-accounts.csv"',
  );
  expect(api.listGlAccounts).toHaveBeenCalledExactlyOnceWith(session, { export: '1' });
  expect(await response.text()).toBe(
    '"Code","Name","Type","Parent code","Postable","Control","Currency","Status","Example","Balance (NPR)"\r\n' +
      '"1000","Assets","asset","","No","No","NPR","active","Yes","12.00"\r\n' +
      '"1010","Bank","asset","1000","Yes","Yes","NPR","active","Yes","12.00"\r\n',
  );
});
it('answers 403 without the read grant', async () => {
  grants.live.clear();
  const response = await GET();
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: { message: 'Your roles do not include the chart of accounts.' },
  });
  expect(api.listGlAccounts).not.toHaveBeenCalled();
});
