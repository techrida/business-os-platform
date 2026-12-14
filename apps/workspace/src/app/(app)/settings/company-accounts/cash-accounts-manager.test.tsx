import type { CashAccountDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('./cash-actions', () => ({
  createCashAccountAction: vi.fn(),
  retireCashAccountAction: vi.fn(),
}));

import { CashAccountsManager } from './cash-accounts-manager';

const account: CashAccountDto = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Petty cash',
  currency: 'NPR',
  custodianUserId: null,
  status: 'active',
  retiredAt: null,
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  custodianName: null,
  balance: '0.00',
};

it('W8 shows the cash account fields, balance table and retire action', () => {
  const html = renderToStaticMarkup(
    <CashAccountsManager
      accounts={[account]}
      currencies={[{ value: 'NPR', label: 'NPR', enabled: true }]}
      idempotencyKey="22222222-2222-4222-8222-222222222222"
    />,
  );
  expect(html).toContain('aria-label="Add a cash account"');
  expect(html).toContain('name="name"');
  expect(html).toContain('name="currency"');
  expect(html).toContain('Add cash account');
  expect(html).toContain('Petty cash');
  expect(html).toContain('>Retire<');
});
