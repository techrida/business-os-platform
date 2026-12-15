import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const session = { accessToken: 'staff-token', orgKind: 'staff', roles: ['accountant'] };
const grants = vi.hoisted(() => new Set<string>());
const api = vi.hoisted(() => ({
  createCashAccount: vi.fn(),
  markPayrollAccount: vi.fn(),
  retireCashAccount: vi.fn(),
}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('../guard', () => ({ requireSection: () => Promise.resolve(session) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grants),
  hasGrant: (value: Set<string>, permission: string) => value.has(permission),
}));
vi.mock('@/lib/api-bank', () => api);
vi.mock('next/cache', () => cache);

const { createCashAccountAction, markPayrollAccountAction, retireCashAccountAction } =
  await import('./cash-actions');
const KEY = '33333333-3333-4333-8333-333333333333';
const ID = '11111111-1111-4111-8111-111111111111';
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  grants.clear();
});

describe('cash account actions', () => {
  it('creates an account with its supplied idempotency key and revalidates settings', async () => {
    api.createCashAccount.mockResolvedValue({ id: ID, name: 'Petty cash' });
    expect(
      await createCashAccountAction(
        { status: 'idle', message: '' },
        form({
          name: ' Petty cash ',
          currency: 'NPR',
          idempotencyKey: KEY,
        }),
      ),
    ).toEqual({ status: 'ok', message: 'Added Petty cash.' });
    expect(api.createCashAccount).toHaveBeenCalledWith(
      session,
      { name: 'Petty cash', currency: 'NPR' },
      KEY,
    );
    expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/company-accounts');
  });

  it('refuses the payroll mark without its live grant and maps a nonempty cash retirement refusal', async () => {
    expect(await markPayrollAccountAction(ID, true, KEY)).toMatchObject({
      status: 'error',
      message: 'Only a holder of the payroll permission can change this mark.',
    });
    expect(api.markPayrollAccount).not.toHaveBeenCalled();

    api.retireCashAccount.mockRejectedValue({
      body: {
        error: {
          code: 'cash_account_has_balance',
          message: 'Cash account has a balance.',
          correlationId: 'cash-retire-test',
        },
      },
    });
    expect(await retireCashAccountAction(ID, 1, KEY)).toMatchObject({
      status: 'error',
      message: 'This cash account still holds money. Move it out first.',
    });
  });
});
