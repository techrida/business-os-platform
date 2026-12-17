// @vitest-environment jsdom
import { EmployeePayableListQuerySchema, MAX_ROWS } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['finance'] as string[], accessToken: 'token' }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
const permissions = vi.hoisted(() => ({
  allowed: new Set<string>(['payables.payout.record', 'expense.read']),
}));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () =>
    Promise.resolve((permission: string) => permissions.allowed.has(permission)),
}));
const api = vi.hoisted(() => ({
  listEmployeePayables: vi.fn(),
  listCompanyBankAccounts: vi.fn(),
}));
vi.mock('@/lib/api-employee-payouts', () => ({
  listEmployeePayables: api.listEmployeePayables,
}));
vi.mock('@/lib/api-company-accounts', () => ({
  listCompanyBankAccounts: api.listCompanyBankAccounts,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/payables/employees',
  useSearchParams: () => new URLSearchParams(),
}));

const { default: EmployeePayablesPage } = await import('./page');

describe('EmployeePayablesPage', () => {
  beforeEach(() => {
    permissions.allowed = new Set(['payables.payout.record', 'expense.read']);
    api.listEmployeePayables.mockReset();
    api.listCompanyBankAccounts.mockReset();
    api.listCompanyBankAccounts.mockResolvedValue([]);
  });

  it('requests a valid page size within MAX_ROWS and shows the empty state when none wait', async () => {
    api.listEmployeePayables.mockResolvedValue({ items: [], total: 0 });

    const html = renderToStaticMarkup(await EmployeePayablesPage());

    expect(api.listEmployeePayables).toHaveBeenCalledTimes(1);
    const [, query] = api.listEmployeePayables.mock.calls[0] as [unknown, { limit?: number }];
    expect(query.limit).toBe(MAX_ROWS);
    expect(EmployeePayableListQuerySchema.safeParse(query).success).toBe(true);
    expect(html).toContain('Nothing waiting for payment.');
  });

  it('renders the Employee payables table when items are waiting', async () => {
    api.listEmployeePayables.mockResolvedValue({
      items: [
        {
          handoffId: '11111111-1111-4111-8111-111111111111',
          kind: 'expense_reimbursement',
          sourceNumber: 'EXP-2082/83-00001',
          employeeId: '22222222-2222-4222-8222-222222222222',
          employeeName: 'Anita Break',
          direction: 'pay',
          amountNpr: '1250.00',
          status: 'open',
          payoutId: null,
          bankLast4: '4321',
          version: 1,
        },
      ],
      total: 1,
    });

    const html = renderToStaticMarkup(await EmployeePayablesPage());

    expect(html).toContain('Employee payables');
    expect(html).toContain('Anita Break');
    expect(html).toContain('EXP-2082/83-00001');
  });
});
