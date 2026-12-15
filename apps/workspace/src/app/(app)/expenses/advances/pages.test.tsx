import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const grants = vi.hoisted(() => ({ values: new Map<string, string>() }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants.values),
  hasGrant: (value: Map<string, string>, key: string) => value.has(key),
  grantScope: (value: Map<string, string>, key: string) => value.get(key),
}));
vi.mock('@/lib/people-viewer.server', () => ({
  loadPeopleViewer: () =>
    Promise.resolve({ grants: grants.values, employeeId: 'employee-1', directReportCount: 0 }),
}));
const api = vi.hoisted(() => ({ listTravelAdvances: vi.fn(), getTravelAdvance: vi.fn() }));
vi.mock('@/lib/api-expenses', () => api);
vi.mock('@/lib/api-admin', () => ({ getSetting: vi.fn() }));
vi.mock('@/lib/api-procurement', () => ({ listCostCenters: vi.fn(() => Promise.resolve([])) }));
vi.mock('@/lib/api-projects', () => ({
  listProjects: vi.fn(() => Promise.resolve({ items: [] })),
}));
vi.mock('@/lib/live-permissions', () => ({
  getMeOrNull: vi.fn(() => Promise.resolve({ id: 'user-1' })),
}));
vi.mock('@/lib/record-approval.server', () => ({
  loadRecordApproval: vi.fn(() => Promise.resolve({ approval: null, canDecide: false })),
}));

const { default: AdvancesPage } = await import('./page');
const { default: TravelAdvancePage } = await import('./[id]/page');
const SESSION = { accessToken: 'test-token', orgKind: 'staff', roles: ['employee'] };
const employee = {
  id: 'employee-1',
  employeeNo: 'D-001',
  displayName: 'Anita Break',
  userId: 'user-1',
};
const AT = '2026-12-07T06:00:00.000Z';
const advance = {
  id: '00000000-0000-4000-8000-0000000000a1',
  number: 'ADV-0001',
  employeeId: employee.id,
  purpose: 'Client visit',
  destination: 'Pokhara',
  tripStart: '2026-12-14',
  tripEnd: '2026-12-16',
  currency: 'NPR',
  amount: '5000.00',
  fxRate: '1.000000',
  fxRateDate: '2026-12-07',
  fxRateSource: 'NPR',
  amountNpr: '5000.00',
  costCenterId: '00000000-0000-4000-8000-0000000000cc',
  projectId: null,
  settlementDueDate: '2027-01-15',
  overPolicy: false,
  status: 'disbursed',
  approvalRequestId: 'approval-1',
  filedBy: 'user-1',
  submittedAt: AT,
  approvedAt: AT,
  disbursedAt: AT,
  settledAt: null,
  version: 3,
  createdAt: AT,
  updatedAt: AT,
  employee,
  outstandingNpr: '2000.00',
  overdue: true,
  entries: [
    {
      id: 'entry-1',
      advanceId: '00000000-0000-4000-8000-0000000000a1',
      entryKind: 'disbursed',
      amountNpr: '5000.00',
      sourceType: 'expense_payment_handoff',
      sourceId: 'handoff-1',
      entryDate: '2026-12-07',
      note: null,
      createdBy: 'user-1',
      createdAt: AT,
    },
  ],
  claims: [
    {
      id: '00000000-0000-4000-8000-0000000000c1',
      number: 'EXP-0001',
      status: 'settled',
      reimbursableNpr: '3000.00',
    },
  ],
  openHandoffKinds: [],
  writeOffEnabled: false,
};
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(SESSION);
  grants.values = new Map([
    ['expense.read', 'own'],
    ['expense.claim', 'own'],
  ]);
});

describe('travel advance pages', () => {
  it('PG1 lists my advances and only offers a request button with the claim grant', async () => {
    api.listTravelAdvances.mockResolvedValue({ items: [advance], total: 1 });
    const html = visible(renderToStaticMarkup((await AdvancesPage()) as ReactElement));
    expect(html).toContain('ADV-0001');
    expect(html).toContain('Paid out');
    expect(html).toContain('Request advance');

    grants.values = new Map([['expense.read', 'own']]);
    const withoutGrant = visible(renderToStaticMarkup((await AdvancesPage()) as ReactElement));
    expect(withoutGrant).not.toContain('Request advance');
  });

  it('PG2 renders approval, ledger and claim history on a travel advance detail', async () => {
    api.getTravelAdvance.mockResolvedValueOnce({
      ...advance,
      status: 'submitted',
      disbursedAt: null,
    });
    const waiting = visible(
      renderToStaticMarkup(
        (await TravelAdvancePage({ params: Promise.resolve({ id: advance.id }) })) as ReactElement,
      ),
    );
    expect(waiting).toContain('Waiting for approval');
    expect(waiting).toContain('Approval');

    api.getTravelAdvance.mockResolvedValueOnce(advance);
    const paid = visible(
      renderToStaticMarkup(
        (await TravelAdvancePage({ params: Promise.resolve({ id: advance.id }) })) as ReactElement,
      ),
    );
    expect(paid).toContain('Paid out');
    expect(paid).toContain('Movements');
    expect(paid).toContain('Claims');
    expect(paid).toContain('EXP-0001');
  });
});
