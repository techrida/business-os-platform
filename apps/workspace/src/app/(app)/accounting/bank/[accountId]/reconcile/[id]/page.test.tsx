import type { BankReconciliationDetailDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import ReconciliationPage from './page';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  getBankReconciliation: vi.fn(),
  loadRecordApproval: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/api-bank-reconciliations', () => ({
  getBankReconciliation: mocks.getBankReconciliation,
}));
vi.mock('@/lib/record-approval.server', () => ({
  loadRecordApproval: mocks.loadRecordApproval,
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () =>
    '/accounting/bank/11111111-1111-4111-8111-111111111111/reconcile/22222222-2222-4222-8222-222222222222',
}));

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const REC_ID = '22222222-2222-4222-8222-222222222222';
const session = { accessToken: 'test-token', roles: ['finance'] } as Session;

const approvedRec: BankReconciliationDetailDto = {
  id: REC_ID,
  bankAccountId: ACCOUNT_ID,
  bankAccountName: 'Recon Test',
  asOfDate: '2026-12-17',
  statementBalance: '0.00',
  bookBalance: '0.00',
  difference: '0.00',
  status: 'approved',
  preparedBy: '77777777-7777-4777-8777-777777777777',
  preparedByName: 'Accountant user',
  approvalRequestId: null,
  approvedAt: '2026-12-17T01:00:00Z',
  reopenReason: null,
  version: 2,
  createdAt: '2026-12-17T00:00:00Z',
  updatedAt: '2026-12-17T00:00:00Z',
  statementLines: [],
  bookLines: [],
  groups: [],
  suggestions: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.getBankReconciliation.mockResolvedValue(approvedRec);
  mocks.loadRecordApproval.mockResolvedValue({ approval: null, canDecide: false });
});

describe('ReconciliationPage', () => {
  it('renders an approved reconciliation with its Reopen dialog trigger', async () => {
    const html = renderToStaticMarkup(
      await ReconciliationPage({
        params: Promise.resolve({ accountId: ACCOUNT_ID, id: REC_ID }),
      }),
    );
    expect(html).toContain('Recon Test · as of 2026-12-17 · Approved');
    expect(html).toContain('Reopen');
  });
});
