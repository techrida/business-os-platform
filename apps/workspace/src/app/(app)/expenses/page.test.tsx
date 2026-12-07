import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  usePathname: () => '/expenses',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('./actions', () => ({
  createClaimDraftAction: vi.fn(),
  saveClaimAction: vi.fn(),
  submitClaimAction: vi.fn(),
  cancelClaimAction: vi.fn(),
}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['employee'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const grants = vi.hoisted(() => ({ live: new Map<string, string>() }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants.live),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
  grantScope: (g: Map<string, string>, p: string) => g.get(p),
}));
vi.mock('@/lib/people-viewer.server', () => ({
  loadPeopleViewer: () =>
    Promise.resolve({ grants: grants.live, employeeId: EMPLOYEE, directReportCount: 0 }),
}));
const api = vi.hoisted(() => ({
  listExpenseClaims: vi.fn(),
  getExpenseClaim: vi.fn(),
  listExpenseCategories: vi.fn(),
}));
vi.mock('@/lib/api-expenses', () => api);
vi.mock('@/lib/api-procurement', () => ({ listCostCenters: vi.fn(() => Promise.resolve([])) }));
vi.mock('@/lib/api-projects', () => ({
  listProjects: vi.fn(() => Promise.resolve({ items: [], total: 0 })),
}));

const USER = '00000000-0000-4000-8000-0000000000a1';
const EMPLOYEE = '00000000-0000-4000-8000-0000000000e1';
const CLAIM = '00000000-0000-4000-8000-0000000000c1';
const COST_CENTER = '00000000-0000-4000-8000-0000000000cc';
const AT = '2026-12-07T06:00:00.000Z';
const employee = { id: EMPLOYEE, employeeNo: 'D-001', displayName: 'Anita Break', userId: USER };
const listItem = {
  id: CLAIM,
  number: 'EXP-0001',
  employee,
  purpose: 'Client visit',
  totalNpr: '1000.00',
  payableNpr: '1000.00',
  status: 'submitted',
  overPolicy: false,
  submittedAt: AT,
  version: 3,
};
const submitted = {
  id: CLAIM,
  number: 'EXP-0001',
  employeeId: EMPLOYEE,
  purpose: 'Client visit',
  costCenterId: COST_CENTER,
  projectId: null,
  advanceId: null,
  totalNpr: '1000.00',
  reimbursableNpr: '1000.00',
  advanceAppliedNpr: '0.00',
  payableNpr: '1000.00',
  overPolicy: false,
  status: 'submitted',
  approvalRequestId: null,
  filedBy: USER,
  submittedAt: AT,
  approvedAt: null,
  paidAt: null,
  version: 3,
  createdAt: AT,
  updatedAt: AT,
  employee,
  lines: [],
  advanceNumber: null,
  handoffStatus: null,
};

const { default: ExpensesPage } = await import('./page');
const { default: ExpenseClaimPage } = await import('./claims/[id]/page');

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  grants.live = new Map([
    ['expense.read', 'own'],
    ['expense.claim', 'own'],
  ]);
});

describe('Expenses pages', () => {
  it('the Expenses page lists my claims', async () => {
    api.listExpenseClaims.mockResolvedValue({ items: [listItem], total: 1 });
    const html = renderToStaticMarkup((await ExpensesPage()) as ReactElement);
    expect(html).toMatch(/<h1[^>]*>Expenses<\/h1>/);
    expect(api.listExpenseClaims).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ view: 'mine' }),
    );
    expect(bff.requireStaffSession).toHaveBeenCalledWith('/expenses');
    expect(visible(html)).toContain('New claim');
    expect(html).toContain('href="/expenses/claims/new"');
    expect(visible(html)).toContain('EXP-0001');
  });

  it('the claim page is read-only once submitted', async () => {
    api.getExpenseClaim.mockResolvedValue(submitted);
    const html = renderToStaticMarkup(
      (await ExpenseClaimPage({ params: Promise.resolve({ id: CLAIM }) })) as ReactElement,
    );
    expect(html).toMatch(/<h1[^>]*>Expense claim EXP-0001<\/h1>/);
    expect(visible(html)).toContain('Submitted');
    expect(visible(html)).not.toContain('Save draft');
    expect(visible(html)).toContain('Cancel');
    expect(api.listExpenseCategories).not.toHaveBeenCalled();
  });
});
