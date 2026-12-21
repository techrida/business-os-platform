import type { AccountLedgerDto, FiscalYearDto, GlAccountDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import AccountLedgerPage from './page';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  listFiscalYears: vi.fn(),
  listGlAccounts: vi.fn(),
  getAccountLedger: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/api-gl', () => ({ listGlAccounts: mocks.listGlAccounts }));
vi.mock('@/lib/api-gl-journals', () => ({ getAccountLedger: mocks.getAccountLedger }));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/accounting/accounts/11111111-1111-4111-8111-111111111111',
  useSearchParams: () => new URLSearchParams(),
}));

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const session = { accessToken: 'test-token', roles: ['finance'] } as Session;

const account: GlAccountDto = {
  id: ACCOUNT_ID,
  code: '1100',
  name: 'Trade receivables',
  type: 'asset',
  normalSide: 'debit',
  parentId: null,
  isPostable: true,
  isControl: true,
  currency: null,
  cashFlowTag: null,
  effectiveFrom: '2026-07-17',
  effectiveTo: null,
  status: 'active',
  retiredAt: null,
  isExample: false,
  signoffId: null,
  version: 1,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  depth: 0,
  hasLines: true,
  roles: ['ar_control'],
  balanceNpr: '250.00',
};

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
        id: '33333333-3333-4333-8333-333333333331',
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
        id: '33333333-3333-4333-8333-333333333332',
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

const ledger: AccountLedgerDto = {
  account: { id: ACCOUNT_ID, code: '1100', name: 'Trade receivables' },
  openingNpr: '0.00',
  closingNpr: '250.00',
  lines: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.listFiscalYears.mockResolvedValue(years);
  mocks.listGlAccounts.mockResolvedValue([account]);
  mocks.getAccountLedger.mockResolvedValue(ledger);
});

describe('AccountLedgerPage', () => {
  it('accepts a period date range from trial balance drill-down', async () => {
    const html = renderToStaticMarkup(
      await AccountLedgerPage({
        params: Promise.resolve({ id: ACCOUNT_ID }),
        searchParams: Promise.resolve({ period: '2026-12-16..2027-01-14' }),
      }),
    );
    expect(html).toContain('1100 · Trade receivables');
    expect(mocks.getAccountLedger).toHaveBeenCalledExactlyOnceWith(session, ACCOUNT_ID, {
      from: '2026-12-16',
      to: '2027-01-14',
      limit: 100,
      offset: 0,
    });
  });

  it('accepts from and to query parameters from statement drill-down', async () => {
    await AccountLedgerPage({
      params: Promise.resolve({ id: ACCOUNT_ID }),
      searchParams: Promise.resolve({ from: '2026-11-17', to: '2026-12-15' }),
    });
    expect(mocks.getAccountLedger).toHaveBeenCalledExactlyOnceWith(session, ACCOUNT_ID, {
      from: '2026-11-17',
      to: '2026-12-15',
      limit: 100,
      offset: 0,
    });
  });
});
