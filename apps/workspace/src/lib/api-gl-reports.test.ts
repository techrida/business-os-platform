import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  GlStatementQuery,
  ProjectProfitabilityDto,
  ProjectProfitabilityQuery,
} from '@bos/contracts';

import { makeStatementDto } from '../app/(app)/accounting/reports/_lib/statement-test-fixtures';
import {
  exportBalanceSheet,
  exportCashFlow,
  exportProfitAndLoss,
  exportProjectProfitability,
  getCashFlow,
  getProjectProfitability,
} from './api-gl-reports';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));

const session = { roles: ['accountant'] } as Session;
const profitAndLossBody = {
  from: '2026-07-01',
  to: '2026-07-31',
  compareFrom: '2026-06-01',
  compareTo: '2026-06-30',
  projectId: '11111111-1111-4111-8111-111111111111',
};
const balanceSheetBody = { asOf: '2026-07-31', compareAsOf: '2026-06-30' };
const dto = makeStatementDto({ reviewed: true });
const cashFlowDto = makeStatementDto({ kind: 'cash_flow', reviewed: true });
const projectProfitabilityDto: ProjectProfitabilityDto = {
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
      timesheetCost: [{ currency: 'NPR', amount: '1200.00' }],
    },
  ],
  totalRevenueNpr: '1000.00',
  totalDirectCostNpr: '400.00',
  totalMarginNpr: '600.00',
};
const cashFlowQuery: GlStatementQuery = {
  from: '2026-07-01',
  to: '2026-07-31',
  compareFrom: '2026-06-01',
  compareTo: '2026-06-30',
};
const projectProfitabilityQuery: ProjectProfitabilityQuery = {
  from: '2026-07-01',
  to: '2026-07-31',
  projectId: '11111111-1111-4111-8111-111111111111',
};

const jsonPost = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

beforeEach(() => vi.clearAllMocks());

describe('GL report exports', () => {
  it.each([
    {
      name: 'posts the P&L export body to the dedicated API route',
      call: () => exportProfitAndLoss(session, profitAndLossBody),
      response: dto,
      path: '/v1/gl/reports/profit-and-loss/export',
      init: jsonPost(profitAndLossBody),
    },
    {
      name: 'posts the balance-sheet export body to the dedicated API route',
      call: () => exportBalanceSheet(session, balanceSheetBody),
      response: dto,
      path: '/v1/gl/reports/balance-sheet/export',
      init: jsonPost(balanceSheetBody),
    },
    {
      name: 'gets cash flow with a read-only statement query',
      call: () => getCashFlow(session, cashFlowQuery),
      response: cashFlowDto,
      path: '/v1/gl/reports/cash-flow?from=2026-07-01&to=2026-07-31&compareFrom=2026-06-01&compareTo=2026-06-30',
      init: undefined,
    },
    {
      name: 'posts cash flow exports to the dedicated API route',
      call: () => exportCashFlow(session, cashFlowQuery),
      response: cashFlowDto,
      path: '/v1/gl/reports/cash-flow/export',
      init: jsonPost(cashFlowQuery),
    },
    {
      name: 'gets project profitability with a read-only query',
      call: () => getProjectProfitability(session, projectProfitabilityQuery),
      response: projectProfitabilityDto,
      path: '/v1/gl/reports/project-profitability?from=2026-07-01&to=2026-07-31&projectId=11111111-1111-4111-8111-111111111111',
      init: undefined,
    },
    {
      name: 'posts project profitability exports to the dedicated API route',
      call: () => exportProjectProfitability(session, projectProfitabilityQuery),
      response: projectProfitabilityDto,
      path: '/v1/gl/reports/project-profitability/export',
      init: jsonPost(projectProfitabilityQuery),
    },
  ])('$name', async ({ call, response, path, init }) => {
    api.apiFetch.mockResolvedValue(Response.json(response));

    expect(await call()).toEqual(response);
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(session, path, init);
  });
});
