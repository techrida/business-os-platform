import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn<() => Promise<unknown>>(),
  can: vi.fn<(permission: string) => boolean>(),
  listFiscalYears: vi.fn(),
  exportProfitAndLoss: vi.fn(),
}));
vi.mock('@/lib/bff', async (original) => ({
  ...(await original<typeof import('@/lib/bff')>()),
  routeSession: mocks.routeSession,
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/api-gl-reports', () => ({ exportProfitAndLoss: mocks.exportProfitAndLoss }));

const { GET } = await import('./route');
const session = { accessToken: 'test-token', orgKind: 'staff' } as Session;
const dto = {
  kind: 'profit_and_loss',
  layoutId: '22222222-2222-4222-8222-222222222222',
  isExample: true,
  reviewed: true,
  from: '2026-07-01',
  to: '2026-07-31',
  compareFrom: '2026-06-01',
  compareTo: '2026-06-30',
  drillFrom: '2026-07-01',
  booksState: 'trial',
  unpostedEvents: 0,
  unmappedCodes: [],
  lines: [],
};
const request = (query: string) =>
  new Request(`https://workspace.example/accounting/reports/profit-and-loss/export?${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
  mocks.can.mockReturnValue(true);
  mocks.listFiscalYears.mockResolvedValue([]);
  mocks.exportProfitAndLoss.mockResolvedValue(dto);
});

describe('the P&L export route', () => {
  it('sends the report periods and project filter to the API export client', async () => {
    const res = await GET(
      request(
        'period=2026-07-01..2026-07-31&compare=2026-06-01..2026-06-30&projectId=11111111-1111-4111-8111-111111111111',
      ),
    );

    expect(mocks.exportProfitAndLoss).toHaveBeenCalledExactlyOnceWith(session, {
      from: '2026-07-01',
      to: '2026-07-31',
      compareFrom: '2026-06-01',
      compareTo: '2026-06-30',
      projectId: '11111111-1111-4111-8111-111111111111',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toContain(
      'profit-and-loss-2026-07-01-2026-07-31.csv',
    );
  });
});
