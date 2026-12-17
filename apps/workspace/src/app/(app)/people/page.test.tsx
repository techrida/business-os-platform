import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listEmployees: vi.fn(),
  loadPeopleViewer: vi.fn(),
  hasGrant: vi.fn(),
  grantScope: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn(() => Promise.resolve({ accessToken: 'test' })),
}));
vi.mock('@/lib/api-employees', () => ({ listEmployees: mocks.listEmployees }));
vi.mock('@/lib/people-viewer.server', () => ({ loadPeopleViewer: mocks.loadPeopleViewer }));
vi.mock('@/lib/grants', () => ({ hasGrant: mocks.hasGrant, grantScope: mocks.grantScope }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('./_components/employees-filters', () => ({
  EmployeesFilters: () => <div>Search employees</div>,
}));

import EmployeesPage from './page';

describe('People directory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadPeopleViewer.mockResolvedValue({
      grants: new Map(),
      employeeId: null,
      directReportCount: 0,
    });
    mocks.hasGrant.mockImplementation(
      (_grants, permission) =>
        permission === 'employee.directory.read' || permission === 'employee.write',
    );
    mocks.grantScope.mockReturnValue('all');
  });
  it('shows Employees, the incomplete total and the add action for an all reader', async () => {
    mocks.listEmployees
      .mockResolvedValueOnce({ items: [], total: 0 })
      .mockResolvedValueOnce({ items: [], total: 4 });
    const html = renderToStaticMarkup(await EmployeesPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Employees');
    expect(html).toContain('Incomplete (4)');
    expect(html).toContain('Add employee');
    expect(mocks.listEmployees).toHaveBeenCalledTimes(2);
  });
  it('hides Add employee and the incomplete count from an own reader', async () => {
    mocks.hasGrant.mockImplementation(
      (_grants, permission) => permission === 'employee.directory.read',
    );
    mocks.grantScope.mockReturnValue('own');
    mocks.listEmployees.mockResolvedValue({ items: [], total: 0 });
    const html = renderToStaticMarkup(await EmployeesPage({ searchParams: Promise.resolve({}) }));
    expect(html).not.toContain('Add employee');
    expect(html).not.toContain('Incomplete (');
    expect(html).toContain('No employees yet');
    expect(mocks.listEmployees).toHaveBeenCalledTimes(1);
  });
});
