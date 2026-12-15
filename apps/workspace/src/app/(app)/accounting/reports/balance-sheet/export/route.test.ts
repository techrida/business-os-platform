import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn<() => Promise<unknown>>(),
  can: vi.fn<(permission: string) => boolean>(),
  exportBalanceSheet: vi.fn(),
}));
vi.mock('@/lib/bff', async (original) => ({
  ...(await original<typeof import('@/lib/bff')>()),
  routeSession: mocks.routeSession,
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/api-gl-reports', () => ({ exportBalanceSheet: mocks.exportBalanceSheet }));

const { GET } = await import('./route');
const session = { accessToken: 'test-token', orgKind: 'staff' } as Session;
const dto = {
  kind: 'balance_sheet',
  layoutId: '22222222-2222-4222-8222-222222222222',
  isExample: true,
  reviewed: true,
  from: null,
  to: '2026-07-31',
  compareFrom: null,
  compareTo: '2026-06-30',
  drillFrom: '2026-07-01',
  booksState: 'trial',
  unpostedEvents: 0,
  unmappedCodes: [],
  lines: [],
};
const request = (query: string) =>
  new Request(`https://workspace.example/accounting/reports/balance-sheet/export?${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
  mocks.can.mockReturnValue(true);
  mocks.exportBalanceSheet.mockResolvedValue(dto);
});

describe('the balance-sheet export route', () => {
  it('sends the as-of dates to the API export client', async () => {
    const res = await GET(request('asOf=2026-07-31&compareAsOf=2026-06-30'));

    expect(mocks.exportBalanceSheet).toHaveBeenCalledExactlyOnceWith(session, {
      asOf: '2026-07-31',
      compareAsOf: '2026-06-30',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toContain('balance-sheet-2026-07-31.csv');
  });
});
