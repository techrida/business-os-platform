// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountForm } from '@/test/form-interactions';
import type { TimesheetEntryDto, ProjectDto } from '@bos/contracts';
import { ApiError } from '@/lib/api';

const mocks = vi.hoisted(() => ({
  getGrants: vi.fn(),
  getInboxPage: vi.fn(),
  getApprovalRequest: vi.fn(),
  getWorkdaySettings: vi.fn(),
  listTimesheetEntries: vi.fn(),
  listTimesheetProjects: vi.fn(),
  getPmProject: vi.fn(),
  listWorkItems: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (grants: Map<string, string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/api-kernel', () => ({
  getInboxPage: mocks.getInboxPage,
  getApprovalRequest: mocks.getApprovalRequest,
}));
vi.mock('@/lib/api-timesheets', () => ({
  getWorkdaySettings: mocks.getWorkdaySettings,
  listTimesheetEntries: mocks.listTimesheetEntries,
  listTimesheetProjects: mocks.listTimesheetProjects,
}));
vi.mock('@/lib/api-pm', () => ({
  getPmProject: mocks.getPmProject,
  listWorkItems: mocks.listWorkItems,
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ accessToken: 'test' }),
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: () => Promise.resolve({ id: 'staff' }) }));
vi.mock('./actions', () => ({
  saveEntryAction: vi.fn(),
  workItemsAction: vi.fn(),
  projectOptionsAction: vi.fn(),
  submitEntriesAction: vi.fn(),
  deleteEntryAction: vi.fn(),
  decideEntriesAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
const { default: TimesheetsPage } = await import('./page');

const project = {
  id: 'project',
  code: 'PRJ-01',
  name: 'Project Alpha',
  team: [{ userId: 'staff' }],
  projectManagerUserId: 'manager',
} as ProjectDto;
const entry: TimesheetEntryDto = {
  id: 'entry',
  userId: 'staff',
  projectId: 'project',
  workItemId: null,
  workDate: '2026-12-01',
  unit: 'hours',
  quantity: '2',
  hours: '2.00',
  billable: true,
  description: 'Design',
  status: 'returned',
  approvalRequestId: 'request',
  version: 2,
  updatedAt: '2026-12-01T00:00:00Z',
  costCurrency: 'NPR',
  computedCost: '456.00',
};
let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.clearAllMocks();
  mocks.getGrants.mockResolvedValue(
    new Map([
      ['timesheet.read', 'own'],
      ['timesheet.write', 'own'],
      ['timesheet.submit', 'own'],
    ]),
  );
  mocks.getInboxPage.mockRejectedValue(new ApiError(403, 'Forbidden'));
  mocks.getWorkdaySettings.mockResolvedValue({ workdayHours: '7.5', version: 1 });
  mocks.listTimesheetEntries.mockResolvedValue({ items: [entry], total: 1 });
  mocks.listTimesheetProjects.mockResolvedValue([project]);
  mocks.getPmProject.mockResolvedValue(project);
  mocks.listWorkItems.mockResolvedValue([]);
  mocks.getApprovalRequest.mockResolvedValue({
    actions: [
      { action: 'return', createdAt: '2026-12-01T00:00:00Z', comment: 'Add meeting notes' },
    ],
  });
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});
describe('Timesheets page permissions and hydration', () => {
  it('falls back from denied approvals and hydrates the returned reason without exposing cost', async () => {
    mounted = await mountForm(
      await TimesheetsPage({
        searchParams: Promise.resolve({
          tab: 'approvals',
          from: '2026-12-01',
          to: '2026-12-05',
          status: 'returned',
        }),
      }),
    );
    expect(mounted.container.textContent).toContain('My time');
    expect(mounted.container.textContent).not.toContain('Approvals');
    expect(mounted.container.textContent).toContain('Add meeting notes');
    expect(mounted.container.textContent).not.toContain('456.00');
    expect(mocks.getInboxPage).toHaveBeenCalledWith(expect.anything(), {
      documentType: ['timesheet_entry'],
      limit: 100,
    });
    expect(mocks.listTimesheetEntries).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ from: '2026-12-01', to: '2026-12-05', status: ['returned'] }),
    );
  });
  it('renders cost when the live grant is present', async () => {
    mocks.getGrants.mockResolvedValue(
      new Map([
        ['timesheet.read', 'own'],
        ['timesheet.cost.read', 'all'],
      ]),
    );
    mounted = await mountForm(await TimesheetsPage({ searchParams: Promise.resolve({}) }));
    expect(mounted.container.textContent).toContain('NPR 456.00');
    expect(mounted.container.textContent).toContain('Billable amount');
    expect(mounted.container.textContent).not.toContain('Save draft');
  });
  it('reports denied entries and settings inside the page', async () => {
    mocks.getWorkdaySettings.mockRejectedValue(new ApiError(403, 'Forbidden'));
    mocks.listTimesheetEntries.mockRejectedValue(new ApiError(403, 'Forbidden'));
    mounted = await mountForm(await TimesheetsPage({ searchParams: Promise.resolve({}) }));
    expect(mounted.container.textContent).toContain('You do not have access to workday settings.');
    expect(mounted.container.textContent).toContain(
      'You do not have access to your timesheet entries.',
    );
  });
  it('hides Approvals from a non-approver whose inbox answers an empty list', async () => {
    mocks.getInboxPage.mockResolvedValue({ items: [], total: 0 });
    mounted = await mountForm(
      await TimesheetsPage({ searchParams: Promise.resolve({ tab: 'approvals' }) }),
    );
    expect(mounted.container.textContent).not.toContain('Approvals');
    expect(mocks.listTimesheetEntries).toHaveBeenCalled();
  });
  it('shows an empty Approvals tab to a holder of the approval grant', async () => {
    mocks.getGrants.mockResolvedValue(
      new Map([
        ['timesheet.read', 'own'],
        ['approvals.requests.act', 'all'],
      ]),
    );
    mocks.getInboxPage.mockResolvedValue({ items: [], total: 0 });
    mounted = await mountForm(
      await TimesheetsPage({ searchParams: Promise.resolve({ tab: 'approvals' }) }),
    );
    expect(mounted.container.textContent).toContain('Approvals');
  });
  it('shows an approval snapshot and its person when the inbox is accessible', async () => {
    mocks.getInboxPage.mockResolvedValue({
      items: [
        {
          requestId: 'approval',
          version: 8,
          reason: 'Project manager',
          submittedAt: '2026-12-01T00:00:00Z',
        },
      ],
      total: 1,
    });
    mocks.getApprovalRequest.mockResolvedValue({
      snapshot: { timesheetEntry: { ...entry, projectCode: 'PRJ-01' } },
      people: [{ userId: 'staff', name: 'Tara' }],
    });
    mounted = await mountForm(
      await TimesheetsPage({ searchParams: Promise.resolve({ tab: 'approvals' }) }),
    );
    expect(mounted.container.textContent).toContain('Approvals');
    expect(mounted.container.textContent).toContain('Tara');
    expect(mounted.container.textContent).toContain('Project manager');
    expect(mounted.container.textContent).toContain('PRJ-01');
    expect(mounted.container.textContent).toContain('Design');
    expect(mocks.listTimesheetEntries).not.toHaveBeenCalled();
  });
});
