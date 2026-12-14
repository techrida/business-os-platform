import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getEmployee: vi.fn(),
  getLineManager: vi.fn(),
  listEmployeeBankAccounts: vi.fn(),
  listEmployeeManagers: vi.fn(),
  listEmployeePositions: vi.fn(),
  listEmployees: vi.fn(),
  listPositions: vi.fn(),
  listActiveStaff: vi.fn(),
  loadPeopleViewer: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn(() => Promise.resolve({ accessToken: 'test' })),
}));
vi.mock('@/lib/api-employees', () => ({
  getEmployee: mocks.getEmployee,
  getLineManager: mocks.getLineManager,
  listEmployeeBankAccounts: mocks.listEmployeeBankAccounts,
  listEmployeeManagers: mocks.listEmployeeManagers,
  listEmployeePositions: mocks.listEmployeePositions,
  listEmployees: mocks.listEmployees,
  listPositions: mocks.listPositions,
}));
vi.mock('@/lib/api-departments', () => ({ listActiveStaff: mocks.listActiveStaff }));
vi.mock('@/lib/people-viewer.server', () => ({ loadPeopleViewer: mocks.loadPeopleViewer }));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));
vi.mock('@/components/people/employee-tab-panels', () => ({ EMPLOYEE_TAB_PANELS: {} }));
vi.mock('../_components/employee-header', () => ({
  EmployeeHeader: () => <div>Employee header</div>,
}));
vi.mock('../_components/employment-tab', () => ({
  EmploymentTab: () => <div>Employment panel</div>,
}));
vi.mock('../_components/personal-tab', () => ({ PersonalTab: () => <div>Personal panel</div> }));
vi.mock('../_components/bank-and-ids-tab', () => ({
  BankAndIdsTab: () => <div>Bank and IDs panel</div>,
}));
vi.mock('../_components/command-button', () => ({
  CommandButton: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock('../_components/people-dialogs', () => ({
  AssignManagerDialog: () => <button>Assign manager</button>,
  AssignPositionDialog: () => <button>Assign position</button>,
  LinkUserDialog: () => <button>Link login</button>,
  RecordExitDialog: () => <button>Record exit</button>,
  RehireDialog: () => <button>Rehire</button>,
}));
vi.mock('../_components/employee-form', () => ({ EmployeeForm: () => <div>Employee form</div> }));
vi.mock('../actions', () => ({
  moveStatusAction: vi.fn(),
  unlinkLoginAction: vi.fn(),
  updateEmployeeAction: vi.fn(),
}));

import EmployeePage from './page';

const employeeId = '00000000-0000-4000-8000-000000000001';
const params = Promise.resolve({ id: employeeId });
const searchParams = Promise.resolve({});

describe('Employee page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLineManager.mockResolvedValue(null);
    mocks.listEmployeeBankAccounts.mockResolvedValue(null);
    mocks.listEmployeeManagers.mockResolvedValue([]);
    mocks.listEmployeePositions.mockResolvedValue([]);
    mocks.listEmployees.mockResolvedValue({ items: [], total: 0 });
    mocks.listPositions.mockResolvedValue({ items: [], total: 0 });
    mocks.listActiveStaff.mockResolvedValue([]);
    mocks.loadPeopleViewer.mockResolvedValue({
      grants: new Map(),
      employeeId: null,
      directReportCount: 0,
    });
  });

  it('shows only Overview when the record has no readable employee details', async () => {
    mocks.getEmployee.mockResolvedValue({ id: employeeId, displayName: 'Anita Break' });
    const html = renderToStaticMarkup(await EmployeePage({ params, searchParams }));
    expect(html).toContain('Overview');
    expect(html).not.toContain('Employment');
    expect(html).not.toContain('Personal');
    expect(html).not.toContain('Bank and IDs');
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  it('shows HR employment actions that fit an active record', async () => {
    mocks.getEmployee.mockResolvedValue({
      id: employeeId,
      displayName: 'Anita Break',
      employeeNo: 'E-100',
      legalName: 'Anita Break',
      status: 'active',
      userId: null,
      version: 2,
    });
    mocks.loadPeopleViewer.mockResolvedValue({
      grants: new Map([
        ['employee.write', 'all'],
        ['employee.directory.read', 'all'],
        ['people.structure.manage', 'all'],
      ]),
      employeeId: null,
      directReportCount: 0,
    });
    const html = renderToStaticMarkup(await EmployeePage({ params, searchParams }));
    expect(html).toContain('Edit');
    expect(html).toContain('Assign manager');
    expect(html).toContain('Assign position');
    expect(html).toContain('Suspend');
    expect(html).toContain('Record exit');
    expect(html).not.toContain('Activate');
    expect(html).not.toContain('Rehire');
  });
});
