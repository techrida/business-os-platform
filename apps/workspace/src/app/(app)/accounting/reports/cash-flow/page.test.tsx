import type { StatementDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import CashFlowPage from './page';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  listFiscalYears: vi.fn(),
  getNumberSystems: vi.fn(),
  getCashFlow: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: mocks.getNumberSystems }));
vi.mock('@/lib/api-gl-reports', () => ({ getCashFlow: mocks.getCashFlow }));

const session = { accessToken: 'test-token', roles: ['management'] } as Session;
const report: StatementDto = {
  kind: 'cash_flow',
  layoutId: '22222222-2222-4222-8222-222222222222',
  isExample: false,
  reviewed: true,
  from: '2026-07-01',
  to: '2026-07-31',
  compareFrom: null,
  compareTo: null,
  drillFrom: '2026-07-01',
  booksState: 'trial',
  unpostedEvents: 0,
  unmappedCodes: [],
  lines: [
    {
      lineNo: 1,
      label: 'Net profit',
      depth: 0,
      kind: 'accounts',
      amountNpr: '8000.00',
      compareNpr: null,
      accountIds: [],
      accounts: [],
    },
    {
      lineNo: 2,
      label: 'Changes in operating balances',
      depth: 0,
      kind: 'accounts',
      amountNpr: '0.00',
      compareNpr: null,
      accountIds: [],
      accounts: [],
    },
    {
      lineNo: 3,
      label: 'Cash from operations',
      depth: 0,
      kind: 'subtotal',
      amountNpr: '8000.00',
      compareNpr: null,
      accountIds: [],
      accounts: [],
    },
    {
      lineNo: 4,
      label: 'Cash from investing',
      depth: 0,
      kind: 'accounts',
      amountNpr: '-8000.00',
      compareNpr: null,
      accountIds: [],
      accounts: [],
    },
    {
      lineNo: 5,
      label: 'Cash from financing',
      depth: 0,
      kind: 'accounts',
      amountNpr: '50000.00',
      compareNpr: null,
      accountIds: [],
      accounts: [],
    },
    {
      lineNo: 6,
      label: 'Net change in cash',
      depth: 0,
      kind: 'subtotal',
      amountNpr: '50000.00',
      compareNpr: null,
      accountIds: [],
      accounts: [],
    },
    {
      lineNo: 7,
      label: 'Change in bank and cash',
      depth: 0,
      kind: 'accounts',
      amountNpr: '50000.00',
      compareNpr: null,
      accountIds: [],
      accounts: [],
    },
  ],
};

async function render() {
  return renderToStaticMarkup(
    await CashFlowPage({
      searchParams: Promise.resolve({ period: '2026-07-01..2026-07-31' }),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.listFiscalYears.mockResolvedValue([]);
  mocks.getNumberSystems.mockResolvedValue({
    NPR: 'international',
    INR: 'international',
    USD: 'international',
  });
  mocks.getCashFlow.mockResolvedValue(report);
});

describe('cash-flow page', () => {
  it('shows the seven lines and the export link', async () => {
    const html = await render();

    expect(html).toContain('Cash flow');
    expect(html).toContain('Net change in cash');
    expect(html).toContain('Change in bank and cash');
    expect(html).toContain('Export CSV');
    expect(mocks.getCashFlow).toHaveBeenCalledExactlyOnceWith(session, {
      from: '2026-07-01',
      to: '2026-07-31',
    });
  });
});
