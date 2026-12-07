import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const nav = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));
vi.mock('next/navigation', () => ({
  notFound: nav.notFound,
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/leave/admin',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getGrants: vi.fn(),
  loadPeopleViewer: vi.fn(),
  listLeaveYears: vi.fn(),
  listLeaveTypes: vi.fn(),
  listLeaveBalances: vi.fn(),
  listEmployees: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (grants: Map<string, string>, permission: string) => grants.has(permission),
  grantScope: (grants: Map<string, string>, permission: string) => grants.get(permission),
}));
vi.mock('@/lib/people-viewer.server', () => ({ loadPeopleViewer: mocks.loadPeopleViewer }));
vi.mock('@/lib/api-leave', () => ({
  listLeaveYears: mocks.listLeaveYears,
  listLeaveTypes: mocks.listLeaveTypes,
  listLeaveBalances: mocks.listLeaveBalances,
}));
vi.mock('@/lib/api-employees', () => ({ listEmployees: mocks.listEmployees }));

const { default: LeaveAdminPage } = await import('./page');

const AT = '2026-12-01T00:00:00.000Z';
const Y1 = '00000000-0000-4000-8000-0000000000c1';
const ANNUAL = '00000000-0000-4000-8000-0000000000a1';
const CASUAL = '00000000-0000-4000-8000-0000000000a2';
const E1 = '00000000-0000-4000-8000-0000000000e1';
const E2 = '00000000-0000-4000-8000-0000000000e2';

const type = (id: string, key: string, name: string) => ({
  id,
  key,
  name,
  paid: true,
  sensitive: false,
  status: 'active',
  confirmedAt: AT,
  confirmedBy: null,
  createdBy: null,
  version: 3,
  createdAt: AT,
  updatedAt: AT,
  confirmed: true,
  policies: [],
  policyInForce: null,
});
const year = {
  id: Y1,
  label: '2083/84',
  startDate: '2026-07-17',
  endDate: '2027-07-16',
  basis: 'fiscal_year',
  status: 'open',
  closedAt: null,
  closedBy: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};
const balance = (employeeId: string, name: string, typeId: string, typeName: string) => ({
  employee: { id: employeeId, employeeNo: `EMP-${name.length}`, displayName: name, userId: null },
  leaveTypeId: typeId,
  leaveTypeName: typeName,
  leaveYearId: Y1,
  leaveYearLabel: '2083/84',
  balanceDays: '1.50',
  accruedDays: '1.50',
  takenDays: '0.00',
  pendingDays: '0.00',
});
const grantsOf = (scope: string) =>
  new Map<string, string>([
    ['leave.read', scope],
    ['leave.balance.adjust', 'all'],
    ['leave.config.manage', 'all'],
  ]);

const render = async () =>
  renderToStaticMarkup(
    (await LeaveAdminPage({ searchParams: Promise.resolve({}) })) as ReactElement,
  );
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getGrants.mockResolvedValue(grantsOf('all'));
  mocks.loadPeopleViewer.mockResolvedValue({
    grants: grantsOf('all'),
    employeeId: null,
    directReportCount: 0,
  });
  mocks.listLeaveYears.mockResolvedValue([year]);
  mocks.listLeaveTypes.mockResolvedValue([
    type(ANNUAL, 'annual', 'Annual leave'),
    type(CASUAL, 'casual', 'Casual leave'),
  ]);
  mocks.listLeaveBalances.mockResolvedValue({
    items: [
      balance(E1, 'Rich Moneyworth', ANNUAL, 'Annual leave'),
      balance(E1, 'Rich Moneyworth', CASUAL, 'Casual leave'),
      balance(E2, 'Sue Pervisor', ANNUAL, 'Annual leave'),
    ],
    total: 3,
  });
  mocks.listEmployees.mockResolvedValue({ items: [], total: 0 });
});

describe('Leave > Balances', () => {
  it('the balances page shows one column per active type and hides itself without the all grant', async () => {
    const html = await render();
    const text = visible(html);
    expect(html).toMatch(/<h1[^>]*>Leave<\/h1>/);
    expect(html).toContain('Leave balances');
    const head = html.slice(html.indexOf('<thead'), html.indexOf('</thead>'));
    expect(visible(head)).toContain('Employee');
    expect(visible(head)).toContain('Annual leave');
    expect(visible(head)).toContain('Casual leave');
    expect(html).toContain(`href="/leave/admin/${E1}"`);
    expect(html).toContain(`href="/leave/admin/${E2}"`);
    expect(text).toContain('1.5 days');
    expect(mocks.requireStaffSession).toHaveBeenCalledWith('/leave/admin');

    mocks.getGrants.mockResolvedValue(grantsOf('own'));
    await expect(render()).rejects.toThrow('NOT_FOUND');
    expect(nav.notFound).toHaveBeenCalled();
  });
});
