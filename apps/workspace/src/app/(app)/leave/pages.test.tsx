import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock('@/components/people/people-hub-layout', () => ({
  PeopleHubLayout: ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => (
    <main>
      {actions}
      {children}
    </main>
  ),
}));
vi.mock('@/components/people/leave/balance-cards', () => ({
  LeaveBalanceCards: () => <div>Balances</div>,
}));
vi.mock('@/components/people/leave/leave-request-list', () => ({
  LeaveRequestList: ({ requests }: { requests: unknown[] }) => (
    <div>Requests: {requests.length}</div>
  ),
}));
vi.mock('@/components/ui/empty-state', () => ({
  EmptyState: ({ title }: { title: string }) => <p>{title}</p>,
}));
vi.mock('@/components/ui/button', () => ({
  LinkButton: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../settings/section', () => ({
  section: (_label: string, fn: () => Promise<unknown>) =>
    fn().then((data) => ({ ok: true, data })),
}));
vi.mock('../settings/ui', () => ({
  SectionError: ({ message }: { message: string }) => <p>{message}</p>,
}));
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const grants = vi.hoisted(() => ({ getGrants: vi.fn(), hasGrant: vi.fn(), grantScope: vi.fn() }));
vi.mock('@/lib/grants', () => grants);
const viewer = vi.hoisted(() => ({ loadPeopleViewer: vi.fn() }));
vi.mock('@/lib/people-viewer.server', () => viewer);
const api = vi.hoisted(() => ({
  listLeaveBalances: vi.fn(),
  listLeaveRequests: vi.fn(),
  getLeaveRequest: vi.fn(),
  listLeaveTypes: vi.fn(),
}));
vi.mock('@/lib/api-leave', () => api);
vi.mock('@/lib/api-employees', () => ({ listEmployees: vi.fn() }));
vi.mock('@/lib/record-approval.server', () => ({
  loadRecordApproval: vi.fn(() => Promise.resolve({ approval: null, canDecide: false })),
}));
vi.mock('@/components/ui/record-approval-panel', () => ({
  RecordApprovalPanel: ({ reloadHref }: { reloadHref: string }) => (
    <aside>Approval panel: {reloadHref}</aside>
  ),
}));
vi.mock('@/components/people/leave/leave-request-actions', () => ({
  LeaveRequestActions: ({
    request,
    canRequest,
    canDecideCancel,
    canMarkPaper,
  }: Record<string, unknown>) => (
    <aside>
      Actions {String((request as { status: string }).status)} request={String(canRequest)} cancel=
      {String(canDecideCancel)} paper={String(canMarkPaper)}
    </aside>
  ),
}));
vi.mock('@/components/people/leave/leave-request-form', () => ({
  LeaveRequestForm: () => <div>Request form</div>,
}));

const { default: LeavePage } = await import('./page');
const { default: LeaveRequestPage } = await import('./[id]/page');
const session = { accessToken: 't', orgKind: 'staff', roles: ['operations_officer'] } as never;
const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const render = async () => renderToStaticMarkup((await LeavePage()) as ReactElement);

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  grants.getGrants.mockResolvedValue(new Map());
  grants.hasGrant.mockReturnValue(true);
  grants.grantScope.mockReturnValue('own');
  api.listLeaveBalances.mockResolvedValue({ items: [] });
  api.listLeaveRequests.mockResolvedValue({ items: [] });
  api.getLeaveRequest.mockResolvedValue({
    id: '11111111-1111-4111-8111-111111111111',
    number: 'LV-0001',
    employee: { id: 'e1', displayName: 'Anita Break', employeeNo: 'E-1', userId: 'u1' },
    startDate: '2030-12-14',
    endDate: '2030-12-15',
    startPart: 'full',
    endPart: 'full',
    daysCounted: '2.00',
    status: 'approved',
    paid: true,
    approvalRequestId: null,
    filedBy: 'u1',
    submittedAt: null,
    decidedAt: null,
    cancelReason: null,
    version: 2,
    updatedAt: '2026-12-01T00:00:00.000Z',
    calendarSnapshot: null,
    conflicts: [],
    leaveTypeName: 'Annual leave',
  });
  api.listLeaveTypes.mockResolvedValue([]);
});

describe('leave pages (PG1)', () => {
  it('/leave shows balances and requests with the request link', async () => {
    viewer.loadPeopleViewer.mockResolvedValue({ employeeId: 'e1' });
    const html = await render();
    expect(text(html)).toContain('Balances');
    expect(text(html)).toContain('Requests: 0');
    expect(html).toContain('href="/leave/new"');
  });

  it('shows the no-record state when the viewer has no employee', async () => {
    viewer.loadPeopleViewer.mockResolvedValue({ employeeId: null });
    expect(text(await render())).toContain('No employee record yet');
    expect(api.listLeaveBalances).not.toHaveBeenCalled();
    expect(api.listLeaveRequests).not.toHaveBeenCalled();
  });

  it('the record page offers the state and permission appropriate actions (PG2)', async () => {
    const renderRecord = async () =>
      renderToStaticMarkup(
        (await LeaveRequestPage({
          params: Promise.resolve({ id: '11111111-1111-4111-8111-111111111111' }),
        })) as ReactElement,
      );
    const setRequest = (
      status: string,
      startDate = '2030-12-14',
      extra: Record<string, unknown> = {},
    ) => {
      api.getLeaveRequest.mockResolvedValue({
        id: '11111111-1111-4111-8111-111111111111',
        number: 'LV-0001',
        employee: { id: 'e1', displayName: 'Anita Break', employeeNo: 'E-1', userId: 'u1' },
        startDate,
        endDate: '2030-12-15',
        startPart: 'full',
        endPart: 'full',
        daysCounted: '2.00',
        status,
        paid: true,
        approvalRequestId: null,
        filedBy: 'u1',
        submittedAt: null,
        decidedAt: null,
        cancelReason: null,
        version: 2,
        updatedAt: '2026-12-01T00:00:00.000Z',
        calendarSnapshot: null,
        conflicts: [],
        ...extra,
      });
    };

    grants.getGrants.mockResolvedValue(
      new Map([
        ['leave.request', 'own'],
        ['leave.balance.adjust', 'all'],
      ]),
    );
    setRequest('approved');
    let html = await renderRecord();
    expect(html).toContain('Approval panel: /leave/11111111-1111-4111-8111-111111111111');
    expect(html).toContain('Actions approved request=true cancel=true paper=false');

    setRequest('approved', '2026-01-01');
    html = await renderRecord();
    expect(html).toContain('Actions approved request=true cancel=true paper=false');

    setRequest('cancel_requested', '2026-01-01', { cancelReason: 'back early' });
    html = await renderRecord();
    expect(html).toContain('Cancellation reason');
    expect(html).toContain('Actions cancel_requested request=true cancel=true paper=false');

    grants.getGrants.mockResolvedValue(new Map([['leave.sensitive.read', 'all']]));
    grants.grantScope.mockReturnValue('all');
    setRequest('submitted', '2030-12-14', {
      evidenceRequired: true,
      evidenceSeenAt: null,
      evidenceDocumentIds: [],
    });
    html = await renderRecord();
    expect(html).toContain('Actions submitted request=true cancel=true paper=true');
  });
});
