import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectProfitabilityDto } from '@bos/contracts';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn<() => Promise<unknown>>(),
  can: vi.fn<(permission: string) => boolean>(),
  listFiscalYears: vi.fn(),
  exportProjectProfitability: vi.fn(),
}));
vi.mock('@/lib/bff', async (original) => ({
  ...(await original<typeof import('@/lib/bff')>()),
  routeSession: mocks.routeSession,
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/api-gl-reports', () => ({
  exportProjectProfitability: mocks.exportProjectProfitability,
}));

const { GET } = await import('./route');
const session = { accessToken: 'test-token', orgKind: 'staff' } as Session;
const dto: ProjectProfitabilityDto = {
  from: '2026-07-01',
  to: '2026-07-31',
  booksState: 'trial',
  unpostedEvents: 0,
  reviewed: false,
  timesheetCostVisible: true,
  rows: [
    {
      projectId: '11111111-1111-4111-8111-111111111111',
      projectName: 'Field installation',
      revenueNpr: '1000.00',
      directCostNpr: '400.00',
      marginNpr: '600.00',
      marginPct: '60.00',
      timesheetCost: [
        { currency: 'NPR', amount: '1200.00' },
        { currency: 'USD', amount: '15.00' },
      ],
    },
  ],
  totalRevenueNpr: '1000.00',
  totalDirectCostNpr: '400.00',
  totalMarginNpr: '600.00',
};
const request = (query: string) =>
  new Request('https://workspace.example/accounting/reports/projects/export?' + query);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
  mocks.can.mockReturnValue(true);
  mocks.listFiscalYears.mockResolvedValue([]);
  mocks.exportProjectProfitability.mockResolvedValue(dto);
});

describe('the project-profitability export route', () => {
  it('sends the filter and exports the memo and totals', async () => {
    const res = await GET(
      request('period=2026-07-01..2026-07-31&projectId=11111111-1111-4111-8111-111111111111'),
    );

    expect(mocks.exportProjectProfitability).toHaveBeenCalledExactlyOnceWith(session, {
      from: '2026-07-01',
      to: '2026-07-31',
      projectId: '11111111-1111-4111-8111-111111111111',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toContain(
      'project-profitability-2026-07-01-2026-07-31.csv',
    );
    const csv = await res.text();
    expect(csv).toContain('Timesheet cost (memo)');
    expect(csv).toContain('NPR 1200.00; USD 15.00');
    expect(csv).toContain('Total');
  });
});
