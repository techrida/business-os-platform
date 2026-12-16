import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StatementDto } from '@bos/contracts';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn<() => Promise<unknown>>(),
  can: vi.fn<(permission: string) => boolean>(),
  listFiscalYears: vi.fn(),
  exportCashFlow: vi.fn(),
}));
vi.mock('@/lib/bff', async (original) => ({
  ...(await original<typeof import('@/lib/bff')>()),
  routeSession: mocks.routeSession,
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/api-gl-reports', () => ({ exportCashFlow: mocks.exportCashFlow }));

const { GET } = await import('./route');
const session = { accessToken: 'test-token', orgKind: 'staff' } as Session;
const dto: StatementDto = {
  kind: 'cash_flow',
  layoutId: '22222222-2222-4222-8222-222222222222',
  isExample: false,
  reviewed: false,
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
  new Request('https://workspace.example/accounting/reports/cash-flow/export?' + query);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
  mocks.can.mockReturnValue(true);
  mocks.listFiscalYears.mockResolvedValue([]);
  mocks.exportCashFlow.mockResolvedValue(dto);
});

describe('the cash-flow export route', () => {
  it('sends the period and comparison to the dedicated API export client', async () => {
    const res = await GET(request('period=2026-07-01..2026-07-31&compare=2026-06-01..2026-06-30'));

    expect(mocks.exportCashFlow).toHaveBeenCalledExactlyOnceWith(session, {
      from: '2026-07-01',
      to: '2026-07-31',
      compareFrom: '2026-06-01',
      compareTo: '2026-06-30',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toContain('cash-flow-2026-07-01-2026-07-31.csv');
  });
});
