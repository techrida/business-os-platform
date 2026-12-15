import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const held = vi.hoisted(() => new Set<string>());
const api = vi.hoisted(() => ({ listBankAccounts: vi.fn(), listUnassignedDeposits: vi.fn() }));
const session = { accessToken: 'staff-token', orgKind: 'staff', roles: ['accountant'] };
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(session) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(held),
  hasGrant: (grants: Set<string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/api-bank', () => api);

const { default: UnassignedPage } = await import('./page');
const PAYMENT = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const deposit = {
  paymentId: PAYMENT,
  number: 'RCPT-1',
  receivedOn: '2026-12-14',
  customer: { id: CUSTOMER, name: 'Himal Traders' },
  method: 'bank_transfer',
  currency: 'NPR',
  amount: '100.00',
  depositBankAccountId: null,
  depositCashAccountId: null,
  version: 2,
};

beforeEach(() => {
  vi.clearAllMocks();
  held.clear();
  api.listBankAccounts.mockResolvedValue([]);
  api.listUnassignedDeposits.mockResolvedValue({ items: [], total: 0 });
});

const render = (searchParams: Record<string, string | string[]> = {}) =>
  UnassignedPage({ searchParams: Promise.resolve(searchParams) });

it('W7 shows the empty text and only verifiers get the account action', async () => {
  held.add('payment.read');
  held.add('bank.read');
  expect(renderToStaticMarkup(await render())).toContain(
    'Every verified receipt has a deposit account.',
  );

  api.listUnassignedDeposits.mockResolvedValue({ items: [deposit], total: 1 });
  const reader = renderToStaticMarkup(await render());
  expect(reader).not.toContain('Pick the account');
  expect(api.listBankAccounts).not.toHaveBeenCalled();

  held.add('payment.verify');
  const verifier = renderToStaticMarkup(await render());
  expect(verifier).toContain('Pick the account');
  expect(api.listBankAccounts).toHaveBeenCalled();
});
