import type { FiscalYearDto, TrialBalanceDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import TrialBalancePage from './page';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  listFiscalYears: vi.fn(),
  getTrialBalance: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/api-gl-journals', () => ({ getTrialBalance: mocks.getTrialBalance }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/accounting/trial-balance',
  useSearchParams: () => new URLSearchParams(),
}));

const session = { accessToken: 'test-token', roles: ['finance'] } as Session;
const POUSH_ID = '33333333-3333-4333-8333-333333333331';
const ASAR_ID = '33333333-3333-4333-8333-333333333332';

const years: FiscalYearDto[] = [
  {
    id: '22222222-2222-4222-8222-222222222222',
    label: '2083/84',
    startDate: '2026-07-17',
    endDate: '2027-07-16',
    status: 'open',
    closedAt: null,
    closedBy: null,
    closingJournalId: null,
    createdBy: null,
    version: 1,
    createdAt: '2026-07-17T00:00:00Z',
    updatedAt: '2026-07-17T00:00:00Z',
    periods: [
      {
        id: POUSH_ID,
        fiscalYearId: '22222222-2222-4222-8222-222222222222',
        periodNo: 6,
        bsYear: 2083,
        bsMonth: 9,
        name: 'Poush 2083',
        startDate: '2026-12-16',
        endDate: '2027-01-14',
        status: 'open',
        softClosedAt: null,
        softClosedBy: null,
        hardClosedAt: null,
        hardClosedBy: null,
        reopenRequestId: null,
        lastReopenReason: null,
        version: 1,
        createdAt: '2026-07-17T00:00:00Z',
        updatedAt: '2026-07-17T00:00:00Z',
        notPosted: 0,
      },
      {
        id: ASAR_ID,
        fiscalYearId: '22222222-2222-4222-8222-222222222222',
        periodNo: 12,
        bsYear: 2084,
        bsMonth: 3,
        name: 'Asar 2084',
        startDate: '2027-06-15',
        endDate: '2027-07-16',
        status: 'open',
        softClosedAt: null,
        softClosedBy: null,
        hardClosedAt: null,
        hardClosedBy: null,
        reopenRequestId: null,
        lastReopenReason: null,
        version: 1,
        createdAt: '2026-07-17T00:00:00Z',
        updatedAt: '2026-07-17T00:00:00Z',
        notPosted: 0,
      },
    ],
  },
];

const report: TrialBalanceDto = {
  from: '2026-12-16',
  asOf: '2027-01-14',
  state: 'trial',
  rows: [],
  totalDebitNpr: '0.00',
  totalCreditNpr: '0.00',
  unpostedEvents: 0,
  reviewed: true,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-17T06:00:00Z'));
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.listFiscalYears.mockResolvedValue(years);
  mocks.getTrialBalance.mockResolvedValue(report);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TrialBalancePage', () => {
  it('defaults to the fiscal period covering today instead of a future period', async () => {
    const html = renderToStaticMarkup(
      await TrialBalancePage({ searchParams: Promise.resolve({}) }),
    );
    expect(html).toContain('Trial balance');
    expect(mocks.getTrialBalance).toHaveBeenCalledExactlyOnceWith(session, {
      periodId: POUSH_ID,
    });
  });
});
