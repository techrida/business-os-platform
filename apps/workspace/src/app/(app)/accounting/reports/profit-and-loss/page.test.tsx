import type { FiscalYearDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import { makeStatementDto } from '../_lib/statement-test-fixtures';
import ProfitAndLossPage from './page';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  listFiscalYears: vi.fn(),
  listProjects: vi.fn(),
  getNumberSystems: vi.fn(),
  getProfitAndLoss: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/api-projects', () => ({ listProjects: mocks.listProjects }));
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: mocks.getNumberSystems }));
vi.mock('@/lib/api-gl-reports', () => ({ getProfitAndLoss: mocks.getProfitAndLoss }));

const YEARS: FiscalYearDto[] = [];
const STATEMENT = makeStatementDto({
  from: '2026-12-15',
  to: '2026-12-15',
  drillFrom: '2026-12-15',
  lines: [
    {
      lineNo: 1,
      label: 'Net profit',
      depth: 0,
      kind: 'formula',
      amountNpr: '0.00',
      compareNpr: null,
      accountIds: [],
      accounts: [],
    },
  ],
});

async function render(params: { period?: string; compare?: string; projectId?: string } = {}) {
  return renderToStaticMarkup(await ProfitAndLossPage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['management'] });
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.listFiscalYears.mockResolvedValue(YEARS);
  mocks.listProjects.mockResolvedValue({ items: [], total: 0 });
  mocks.getNumberSystems.mockResolvedValue({
    NPR: 'international',
    INR: 'international',
    USD: 'international',
  });
  mocks.getProfitAndLoss.mockResolvedValue(STATEMENT);
});

describe('profit and loss page', () => {
  it('shows the trial banner and the missing-layout notice with an editor link', async () => {
    expect(await render()).toContain('The books are in trial. Figures can still change.');
    mocks.getProfitAndLoss.mockRejectedValue(
      new ApiError(409, 'layout missing', {
        error: { code: 'report_layout_missing', message: 'missing', correlationId: 'test' },
      }),
    );
    const html = await render();
    expect(html).toContain('This report has no active layout yet.');
    expect(html).toContain('href="/settings/report-layouts"');
  });

  it('sends no comparison query for a missing or empty compare parameter', async () => {
    for (const params of [{}, { compare: '' }]) {
      mocks.getProfitAndLoss.mockClear();
      const html = await render(params);
      expect(html).not.toContain('>Comparison</th>');
      expect(mocks.getProfitAndLoss).toHaveBeenCalledTimes(1);
      const query = mocks.getProfitAndLoss.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(query).not.toHaveProperty('compareFrom');
      expect(query).not.toHaveProperty('compareTo');
    }
  });
});
