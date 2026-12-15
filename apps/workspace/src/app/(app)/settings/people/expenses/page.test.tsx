import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/people/expenses',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['finance'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
vi.mock('./actions', () => ({
  createCategoryAction: vi.fn(),
  updateCategoryAction: vi.fn(),
  createLimitAction: vi.fn(),
  updateLimitAction: vi.fn(),
  saveBandsAction: vi.fn(),
  saveAdvancesAction: vi.fn(),
}));
const api = vi.hoisted(() => ({
  listExpenseCategories: vi.fn(),
  listExpenseLimits: vi.fn(),
  listExpenseAccounts: vi.fn(),
  listDepartments: vi.fn(),
  listProjects: vi.fn(),
  getSetting: vi.fn(),
}));
vi.mock('@/lib/api-expenses', () => ({
  listExpenseCategories: api.listExpenseCategories,
  listExpenseLimits: api.listExpenseLimits,
}));
vi.mock('@/lib/api-company-accounts', () => ({ listExpenseAccounts: api.listExpenseAccounts }));
vi.mock('@/lib/api-departments', () => ({ listDepartments: api.listDepartments }));
vi.mock('@/lib/api-projects', () => ({ listProjects: api.listProjects }));
vi.mock('@/lib/api-admin', () => ({ getSetting: api.getSetting }));

const USER = '00000000-0000-4000-8000-0000000000a1';
const ACCOUNT = '00000000-0000-4000-8000-0000000000ac';
const AT = '2026-12-07T06:00:00.000Z';

const { default: ExpenseSetupPage } = await import('./page');

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
  api.listExpenseCategories.mockResolvedValue([
    {
      id: '00000000-0000-4000-8000-0000000000ca',
      name: 'Meals',
      expenseAccountId: ACCOUNT,
      receiptRequired: true,
      receiptExemptBelowNpr: '500.00',
      status: 'active',
      createdBy: USER,
      version: 1,
      createdAt: AT,
      updatedAt: AT,
      expenseAccountName: 'Meals and entertainment',
    },
  ]);
  api.listExpenseLimits.mockResolvedValue([]);
  api.listExpenseAccounts.mockResolvedValue([
    {
      id: ACCOUNT,
      code: '5200',
      name: 'Meals and entertainment',
      status: 'active',
      retiredAt: null,
    },
  ]);
  api.listDepartments.mockResolvedValue({ items: [], unassigned: 0 });
  api.listProjects.mockResolvedValue({ items: [], total: 0 });
  api.getSetting.mockImplementation((_s: Session, key: string) =>
    Promise.resolve({
      key,
      value: key === 'expense.band.management_npr' ? '100000' : '1000000',
      version: null,
    }),
  );
});

describe('Settings > People > Expenses', () => {
  it('the setup page shows categories, limits and bands with marked defaults', async () => {
    const html = renderToStaticMarkup((await ExpenseSetupPage()) as ReactElement);
    const text = visible(html);
    expect(guard.requireSection).toHaveBeenCalledWith('people.expense-setup');
    expect(text).toContain('Categories');
    expect(text).toContain('Limits');
    expect(text).toContain('Approval bands');
    expect(text).toContain('Meals');
    expect(text).toContain('Below NPR 500.00 not needed');
    expect(text).toContain('No limits yet');
    expect(text.match(/Default, please confirm/g)).toHaveLength(2);
  });
  it('warns Finance if the persisted approval bands are inverted', async () => {
    api.getSetting.mockImplementation((_s: Session, key: string) =>
      Promise.resolve({
        key,
        value: key === 'expense.band.management_npr' ? '200000' : '100000',
        version: 1,
      }),
    );
    const html = renderToStaticMarkup((await ExpenseSetupPage()) as ReactElement);
    expect(visible(html)).toContain('The saved approval bands are inverted.');
    expect(visible(html)).toContain('Founder approval');
  });
});
