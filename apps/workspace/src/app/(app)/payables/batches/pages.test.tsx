// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['finance'], accessToken: 'token' }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
const grants = vi.hoisted(() => ({ live: new Map<string, string>() }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants.live),
  hasGrant: (current: Map<string, string>, permission: string) => current.has(permission),
}));
const me = vi.hoisted((): { id: string | null } => ({
  id: '99999999-9999-4999-8999-999999999999',
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: () => Promise.resolve(me) }));
const batchesApi = vi.hoisted(() => ({ listPayoutBatches: vi.fn(), getPayoutBatch: vi.fn() }));
vi.mock('@/lib/api-payout-batches', () => batchesApi);
const payoutsApi = vi.hoisted(() => ({ listPayouts: vi.fn() }));
vi.mock('@/lib/api-payouts', () => payoutsApi);
const accountsApi = vi.hoisted(() => ({ listCompanyBankAccounts: vi.fn() }));
vi.mock('@/lib/api-company-accounts', () => accountsApi);
const adminApi = vi.hoisted(() => ({ getSetting: vi.fn(), putSetting: vi.fn() }));
vi.mock('@/lib/api-admin', () => adminApi);
const documents = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock('@/components/p2/crm/verification-api', () => ({
  ...documents,
}));
vi.mock('@/components/p2/crm/verification-file', () => ({
  fileOf: () => ({ status: 'clean', filename: 'bank.csv', mimeType: 'text/csv', sizeBytes: 100 }),
  downloadHref: () => '/payables/batches/files/batch.csv',
}));
vi.mock('@/lib/display-settings', async (original) => ({
  ...(await original<typeof import('@/lib/display-settings')>()),
  getNumberSystems: () => Promise.resolve(undefined),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('./actions', () => ({
  createPayoutBatchAction: vi.fn(),
  exportPayoutBatchAction: vi.fn(),
  confirmPayoutBatchAction: vi.fn(),
  cancelPayoutBatchAction: vi.fn(),
  setBankFileFormatAction: vi.fn(),
}));

const { default: ListPage } = await import('./page');
const { default: DetailPage } = await import('./[id]/page');

const BATCH = '11111111-1111-4111-8111-111111111111';
const PAYOUT = '22222222-2222-4222-8222-222222222222';
const DOC = '33333333-3333-4333-8333-333333333333';
const at = '2026-12-06T04:00:00.000Z';

const payout = {
  id: PAYOUT,
  number: null,
  seq: null,
  fiscalYear: null,
  payeeKind: 'vendor',
  vendorId: BATCH,
  paymentRequestId: BATCH,
  method: 'bank_transfer',
  fromBankAccountId: BATCH,
  payeeBankLast4: '6789',
  currency: 'NPR',
  amount: '400.00',
  paidOn: '2026-12-06',
  bankReference: 'UTR-1',
  status: 'recorded',
  recordedBy: BATCH,
  confirmedBy: null,
  confirmedAt: null,
  soleEligibleReason: null,
  rejectionReason: null,
  reversalReason: null,
  reversedBy: null,
  reversedAt: null,
  fxRate: null,
  fxSource: null,
  fxDate: null,
  amountNpr: null,
  version: 1,
  createdAt: at,
  updatedAt: at,
  payeeName: 'Himal Supplies',
  fromAccountName: 'Operating account',
  recordedByName: 'Asha Rai',
  confirmedByName: null,
  paymentRequestNumber: 'PAY-0042',
  batchId: null,
  batchNumber: null,
  lines: [],
  proofDocumentIds: [],
  requestOutstanding: '600.00',
};

const batch = (over: Record<string, unknown> = {}) => ({
  id: BATCH,
  number: 'PB-2083-00001',
  seq: 1,
  fiscalYear: '2083/84',
  fromBankAccountId: PAYOUT,
  currency: 'NPR',
  status: 'draft',
  containsSalary: false,
  exportDocumentId: null,
  exportedAt: null,
  exportedBy: null,
  exportCount: 0,
  totalAmount: '400.00',
  confirmedBy: null,
  confirmedAt: null,
  createdBy: '88888888-8888-4888-8888-888888888888',
  version: 1,
  createdAt: at,
  updatedAt: at,
  fromAccountName: 'Operating account',
  payoutCount: 1,
  formatConfirmed: false,
  payouts: [payout],
  payoutIdsWithoutProof: [],
  ...over,
});

const pageText = (markup: string) =>
  new DOMParser().parseFromString(markup, 'text/html').body.textContent ?? '';
const html = async (element: Promise<React.ReactElement>) => renderToStaticMarkup(await element);

beforeEach(() => {
  vi.clearAllMocks();
  grants.live = new Map([
    ['payables.payout.record', 'all'],
    ['payables.payout.confirm', 'all'],
    ['settings.finance.write', 'all'],
  ]);
  me.id = '99999999-9999-4999-8999-999999999999';
  batchesApi.listPayoutBatches.mockResolvedValue({ items: [], total: 0 });
  batchesApi.getPayoutBatch.mockResolvedValue(batch());
  payoutsApi.listPayouts.mockResolvedValue({ items: [], total: 0 });
  accountsApi.listCompanyBankAccounts.mockResolvedValue([]);
  adminApi.getSetting.mockResolvedValue({ value: false, version: 3 });
  documents.getDocument.mockResolvedValue({});
});

describe('payment batch pages', () => {
  it('W3 the list page shows rows, warning, empty state and no permission', async () => {
    batchesApi.listPayoutBatches.mockResolvedValue({
      items: [batch({ formatConfirmed: false })],
      total: 1,
    });
    const list = pageText(await html(ListPage({ searchParams: Promise.resolve({}) })));
    expect(list).toContain('Payment batches');
    expect(list).toContain('From account');
    expect(list).toContain('Payments');
    expect(list).toContain('Exported');
    expect(list).toContain('Format not confirmed by the bank');
    expect(list).toContain('PB-2083-00001');

    batchesApi.listPayoutBatches.mockResolvedValue({ items: [], total: 0 });
    expect(pageText(await html(ListPage({ searchParams: Promise.resolve({}) })))).toContain(
      'No payment batches yet.',
    );

    grants.live = new Map([['settings.finance.write', 'all']]);
    const refused = pageText(await html(ListPage({ searchParams: Promise.resolve({}) })));
    expect(refused).toContain('Your roles do not include payments made.');
  });

  it('W4 the detail page offers export and confirm, and names a salary refusal', async () => {
    const draft = pageText(await html(DetailPage({ params: Promise.resolve({ id: BATCH }) })));
    expect(draft).toContain('Export bank file');

    batchesApi.getPayoutBatch.mockResolvedValue(
      batch({
        status: 'exported',
        exportDocumentId: DOC,
        exportedAt: at,
        exportedBy: PAYOUT,
        exportCount: 2,
        version: 2,
      }),
    );
    const exported = await html(DetailPage({ params: Promise.resolve({ id: BATCH }) }));
    expect(exported).toContain('Confirm the batch');
    expect(exported).toContain('Download bank file');
    expect(exported).toContain('href="/payables/batches/files/batch.csv"');

    batchesApi.getPayoutBatch.mockRejectedValueOnce(
      new ApiError(403, 'forbidden', {
        error: {
          code: 'forbidden',
          message: 'Your roles do not include salary payments',
          correlationId: 'corr-0001',
        },
      }),
    );
    const refused = pageText(await html(DetailPage({ params: Promise.resolve({ id: BATCH }) })));
    expect(refused).toContain('Your roles do not include salary payments.');
  });
});
