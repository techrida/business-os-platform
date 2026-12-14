import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listExpenseClaims: vi.fn(),
  listExpenseHandoffs: vi.fn(),
  getExpenseClaim: vi.fn(),
  listExpenseCategories: vi.fn(),
}));
const guards = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  loadPeopleViewer: vi.fn(),
  getGrants: vi.fn(),
  hasGrant: vi.fn(),
  grantScope: vi.fn(),
  loadRecordApproval: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('@/lib/api-expenses', () => api);
vi.mock('@/lib/bff', () => ({ requireStaffSession: guards.requireStaffSession }));
vi.mock('@/lib/people-viewer.server', () => ({ loadPeopleViewer: guards.loadPeopleViewer }));
vi.mock('@/lib/grants', () => ({
  hasGrant: guards.hasGrant,
  grantScope: guards.grantScope,
  getGrants: guards.getGrants,
}));
vi.mock('@/lib/record-approval.server', () => ({ loadRecordApproval: guards.loadRecordApproval }));
vi.mock('@/lib/api-procurement', () => ({ listCostCenters: vi.fn() }));
vi.mock('@/lib/api-projects', () => ({ listProjects: vi.fn() }));
vi.mock('@/components/people/people-hub-layout', () => ({
  PeopleHubLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/ui/record-approval-panel', () => ({
  RecordApprovalPanel: ({ reloadHref }: { reloadHref: string }) => (
    <div data-reload-href={reloadHref}>Approval route</div>
  ),
}));

const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] };
const viewer = (scope: 'own' | 'all' = 'all', directReportCount = 0) => ({
  grants: new Map([['expense.read', scope]]),
  directReportCount,
});

const { default: TeamPage } = await import('./team/page');
const { default: AllPage } = await import('./all/page');
const { default: ClaimPage } = await import('./claims/[id]/page');

const render = async (element: Promise<ReactElement> | ReactElement) =>
  renderToStaticMarkup(await element);
const notFound = async (run: () => Promise<unknown>) => {
  await expect(run()).rejects.toThrow('NOT_FOUND');
};

beforeEach(() => {
  vi.clearAllMocks();
  guards.requireStaffSession.mockResolvedValue(session);
  guards.loadPeopleViewer.mockResolvedValue(viewer());
  guards.getGrants.mockResolvedValue(new Map());
  guards.hasGrant.mockImplementation((grants: Map<string, string>, permission: string) =>
    grants.has(permission),
  );
  guards.grantScope.mockImplementation((grants: Map<string, string>, permission: string) =>
    grants.get(permission),
  );
  guards.loadRecordApproval.mockResolvedValue({
    approval: { status: 'pending' },
    canDecide: false,
  });
  api.listExpenseClaims.mockResolvedValue({ items: [], total: 0 });
  api.listExpenseHandoffs.mockResolvedValue({ items: [], total: 0 });
  api.getExpenseClaim.mockResolvedValue({
    id: 'claim-1',
    number: 'EC-0001',
    status: 'approved',
    version: 3,
    purpose: 'Client visit',
    employee: { displayName: 'Anita Break' },
    lines: [],
    paidAt: null,
    approvalRequestId: 'request-1',
    handoffStatus: 'open',
    totalNpr: '1500.00',
    reimbursableNpr: '1500.00',
    advanceAppliedNpr: '0.00',
    payableNpr: '1500.00',
  });
});

describe('expense approval pages', () => {
  it('PG1 restricts Team and All to viewers with the relevant reach', async () => {
    guards.loadPeopleViewer.mockResolvedValueOnce(viewer('own', 0));
    await notFound(() => TeamPage());

    guards.loadPeopleViewer.mockResolvedValueOnce(viewer('own', 2));
    const team = await render(TeamPage());
    expect(api.listExpenseClaims).toHaveBeenCalledWith(session, { view: 'team', limit: 100 });
    expect(team).toContain('No expense claims');

    guards.loadPeopleViewer.mockResolvedValueOnce(viewer('own', 0));
    await notFound(() => AllPage({ searchParams: Promise.resolve({}) }));

    guards.loadPeopleViewer.mockResolvedValueOnce(viewer('all', 0));
    await AllPage({ searchParams: Promise.resolve({ view: 'handoffs', status: 'open' }) });
    expect(api.listExpenseHandoffs).toHaveBeenCalledWith(session, { status: ['open'], limit: 200 });
  });

  it('PG2 renders the approval route and payment state on the claim page', async () => {
    const html = await render(ClaimPage({ params: Promise.resolve({ id: 'claim-1' }) }));
    expect(html).toContain('Approval route');
    expect(html).toContain('data-reload-href="/expenses/claims/claim-1"');
    expect(html).toContain('Payment: Waiting for Finance');
  });
});
