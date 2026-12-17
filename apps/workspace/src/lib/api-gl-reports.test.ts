import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  CashFlowExportBody,
  GlStatementQuery,
  ProjectProfitabilityDto,
  ProjectProfitabilityExportBody,
  ProjectProfitabilityQuery,
  StatementDto,
} from '@bos/contracts';
import { exportBalanceSheet, exportProfitAndLoss } from './api-gl-reports';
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
const dto: StatementDto = {
  kind: 'profit_and_loss',
  layoutId: '22222222-2222-4222-8222-222222222222',
  isExample: true,
  reviewed: true,
  from: '2026-07-01',
  to: '2026-07-31',
  compareFrom: null,
  compareTo: null,
  drillFrom: '2026-07-01',
  booksState: 'trial',
  unpostedEvents: 0,
  unmappedCodes: [],
  lines: [],
};
const cashFlowDto: StatementDto = { ...dto, kind: 'cash_flow' };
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
const cashFlowExportBody: CashFlowExportBody = cashFlowQuery;
const projectProfitabilityQuery: ProjectProfitabilityQuery = {
  from: '2026-07-01',
  to: '2026-07-31',
  projectId: '11111111-1111-4111-8111-111111111111',
};
const projectProfitabilityExportBody: ProjectProfitabilityExportBody = projectProfitabilityQuery;

beforeEach(() => vi.clearAllMocks());

describe('GL report exports', () => {
  it('posts the P&L export body to the dedicated API route', async () => {
    api.apiFetch.mockResolvedValue(Response.json(dto));

    expect(await exportProfitAndLoss(session, profitAndLossBody)).toEqual(dto);
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/gl/reports/profit-and-loss/export',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(profitAndLossBody),
      },
    );
  });

  it('posts the balance-sheet export body to the dedicated API route', async () => {
    api.apiFetch.mockResolvedValue(Response.json(dto));

    expect(await exportBalanceSheet(session, balanceSheetBody)).toEqual(dto);
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/gl/reports/balance-sheet/export',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(balanceSheetBody),
      },
    );
  });

  it('gets cash flow with a read-only statement query', async () => {
    api.apiFetch.mockResolvedValue(Response.json(cashFlowDto));
    const methods = (await import('./api-gl-reports')) as unknown as {
      getCashFlow: (session: Session, query: GlStatementQuery) => Promise<StatementDto>;
    };

    expect(await methods.getCashFlow(session, cashFlowQuery)).toEqual(cashFlowDto);
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/gl/reports/cash-flow?from=2026-07-01&to=2026-07-31&compareFrom=2026-06-01&compareTo=2026-06-30',
      undefined,
    );
  });

  it('posts cash flow exports to the dedicated API route', async () => {
    api.apiFetch.mockResolvedValue(Response.json(cashFlowDto));
    const methods = (await import('./api-gl-reports')) as unknown as {
      exportCashFlow: (session: Session, body: CashFlowExportBody) => Promise<StatementDto>;
    };

    expect(await methods.exportCashFlow(session, cashFlowExportBody)).toEqual(cashFlowDto);
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/gl/reports/cash-flow/export',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cashFlowExportBody),
      },
    );
  });

  it('gets project profitability with a read-only query', async () => {
    api.apiFetch.mockResolvedValue(Response.json(projectProfitabilityDto));
    const methods = (await import('./api-gl-reports')) as unknown as {
      getProjectProfitability: (
        session: Session,
        query: ProjectProfitabilityQuery,
      ) => Promise<ProjectProfitabilityDto>;
    };

    expect(await methods.getProjectProfitability(session, projectProfitabilityQuery)).toEqual(
      projectProfitabilityDto,
    );
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/gl/reports/project-profitability?from=2026-07-01&to=2026-07-31&projectId=11111111-1111-4111-8111-111111111111',
      undefined,
    );
  });

  it('posts project profitability exports to the dedicated API route', async () => {
    api.apiFetch.mockResolvedValue(Response.json(projectProfitabilityDto));
    const methods = (await import('./api-gl-reports')) as unknown as {
      exportProjectProfitability: (
        session: Session,
        body: ProjectProfitabilityExportBody,
      ) => Promise<ProjectProfitabilityDto>;
    };

    expect(
      await methods.exportProjectProfitability(session, projectProfitabilityExportBody),
    ).toEqual(projectProfitabilityDto);
    expect(api.apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/gl/reports/project-profitability/export',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(projectProfitabilityExportBody),
      },
    );
  });
});
