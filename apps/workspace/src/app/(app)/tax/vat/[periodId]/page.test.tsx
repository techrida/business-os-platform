import type { FiscalYearDto, TaxReturnDto } from '@bos/contracts';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import VatReturnDetailPage from './page';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  getNumberSystems: vi.fn(),
  listFiscalYears: vi.fn(),
  listTaxReturns: vi.fn(),
  getTaxReturn: vi.fn(),
  listCompanyBankAccounts: vi.fn(),
  listCashAccounts: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: mocks.getNumberSystems }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: mocks.listFiscalYears }));
vi.mock('@/lib/api-tax-returns', () => ({
  listTaxReturns: mocks.listTaxReturns,
  getTaxReturn: mocks.getTaxReturn,
}));
vi.mock('@/lib/api-company-accounts', () => ({
  listCompanyBankAccounts: mocks.listCompanyBankAccounts,
}));
vi.mock('@/lib/api-bank', () => ({ listCashAccounts: mocks.listCashAccounts }));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/tax/vat/33333333-3333-4333-8333-333333333331',
}));

const PERIOD_ID = '33333333-3333-4333-8333-333333333331';
const RETURN_ID = '44444444-4444-4444-8444-444444444441';
const session = { accessToken: 'test-token', roles: ['accountant'] } as Session;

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
        id: PERIOD_ID,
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
    ],
  },
];

const preparedReturn: TaxReturnDto = {
  id: RETURN_ID,
  kind: 'vat',
  fiscalPeriodId: PERIOD_ID,
  periodName: 'Poush 2083',
  revision: 1,
  status: 'prepared',
  figures: {
    salesTaxableNpr: '1000.00',
    salesExemptNpr: '0.00',
    salesExportNpr: '0.00',
    outputVatNpr: '130.00',
    purchasesTaxableNpr: '0.00',
    purchasesExemptNpr: '0.00',
    importsTaxableNpr: '0.00',
    inputVatNpr: '0.00',
    creditNotesVatNpr: '0.00',
    debitNotesVatNpr: '0.00',
    broughtForwardNpr: '0.00',
    netPayableNpr: '130.00',
    carryForwardNpr: '0.00',
  },
  preparedBy: '55555555-5555-4555-8555-555555555555',
  preparedAt: '2026-12-17T00:00:00Z',
  tieOut: null,
  paidNpr: '0.00',
  filingEnabled: false,
  filedOn: null,
  filedBy: null,
  filingReference: null,
  proofDocumentId: null,
  isExample: false,
  version: 2,
  createdAt: '2026-12-17T00:00:00Z',
  updatedAt: '2026-12-17T00:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.getNumberSystems.mockResolvedValue(DEFAULT_NUMBER_SYSTEMS);
  mocks.listFiscalYears.mockResolvedValue(years);
  mocks.listTaxReturns.mockResolvedValue({ items: [preparedReturn], total: 1 });
  mocks.getTaxReturn.mockResolvedValue(preparedReturn);
  mocks.listCompanyBankAccounts.mockResolvedValue([]);
  mocks.listCashAccounts.mockResolvedValue([]);
});

describe('VatReturnDetailPage', () => {
  it('shows the return status and standalone Adjustments label when prepared', async () => {
    const html = renderToStaticMarkup(
      await VatReturnDetailPage({ params: Promise.resolve({ periodId: PERIOD_ID }) }),
    );
    expect(html).toContain('Prepared');
    expect(html).toContain('<span>Adjustments</span>');
  });
});
