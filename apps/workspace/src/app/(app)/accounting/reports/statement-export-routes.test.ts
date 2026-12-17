import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import { makeStatementDto } from './_lib/statement-test-fixtures';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn<() => Promise<unknown>>(),
  can: vi.fn<(permission: string) => boolean>(),
  listFiscalYears: vi.fn(),
  exportBalanceSheet: vi.fn(),
  exportCashFlow: vi.fn(),
  exportProfitAndLoss: vi.fn(),
}));
vi.mock('@/lib/bff', async (original) => ({
  ...(await original<typeof import('@/lib/bff')>()),
  routeSession: mocks.routeSession,
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/api-gl-reports', () => ({
  exportBalanceSheet: mocks.exportBalanceSheet,
  exportCashFlow: mocks.exportCashFlow,
  exportProfitAndLoss: mocks.exportProfitAndLoss,
}));

const balanceSheetRoute = await import('./balance-sheet/export/route');
const cashFlowRoute = await import('./cash-flow/export/route');
const profitAndLossRoute = await import('./profit-and-loss/export/route');

const session = { accessToken: 'test-token', orgKind: 'staff' } as Session;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
  mocks.can.mockReturnValue(true);
  mocks.listFiscalYears.mockResolvedValue([]);
  mocks.exportBalanceSheet.mockResolvedValue(
    makeStatementDto({
      kind: 'balance_sheet',
      reviewed: true,
      from: null,
      to: '2026-07-31',
      compareTo: '2026-06-30',
    }),
  );
  mocks.exportCashFlow.mockResolvedValue(
    makeStatementDto({
      kind: 'cash_flow',
      isExample: false,
      compareFrom: '2026-06-01',
      compareTo: '2026-06-30',
    }),
  );
  mocks.exportProfitAndLoss.mockResolvedValue(
    makeStatementDto({
      kind: 'profit_and_loss',
      reviewed: true,
      compareFrom: '2026-06-01',
      compareTo: '2026-06-30',
    }),
  );
});

describe('statement export routes', () => {
  it.each([
    {
      name: 'balance-sheet export route sends the as-of dates to the API export client',
      get: balanceSheetRoute.GET,
      path: '/accounting/reports/balance-sheet/export?asOf=2026-07-31&compareAsOf=2026-06-30',
      client: mocks.exportBalanceSheet,
      expectedBody: { asOf: '2026-07-31', compareAsOf: '2026-06-30' },
      filename: 'balance-sheet-2026-07-31.csv',
    },
    {
      name: 'cash-flow export route sends the period and comparison to the dedicated API export client',
      get: cashFlowRoute.GET,
      path: '/accounting/reports/cash-flow/export?period=2026-07-01..2026-07-31&compare=2026-06-01..2026-06-30',
      client: mocks.exportCashFlow,
      expectedBody: {
        from: '2026-07-01',
        to: '2026-07-31',
        compareFrom: '2026-06-01',
        compareTo: '2026-06-30',
      },
      filename: 'cash-flow-2026-07-01-2026-07-31.csv',
    },
    {
      name: 'P&L export route sends the report periods and project filter to the API export client',
      get: profitAndLossRoute.GET,
      path: '/accounting/reports/profit-and-loss/export?period=2026-07-01..2026-07-31&compare=2026-06-01..2026-06-30&projectId=11111111-1111-4111-8111-111111111111',
      client: mocks.exportProfitAndLoss,
      expectedBody: {
        from: '2026-07-01',
        to: '2026-07-31',
        compareFrom: '2026-06-01',
        compareTo: '2026-06-30',
        projectId: '11111111-1111-4111-8111-111111111111',
      },
      filename: 'profit-and-loss-2026-07-01-2026-07-31.csv',
    },
  ])('$name', async ({ get, path, client, expectedBody, filename }) => {
    const res = await get(new Request(`https://workspace.example${path}`));

    expect(client).toHaveBeenCalledExactlyOnceWith(session, expectedBody);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toContain(filename);
  });
});
