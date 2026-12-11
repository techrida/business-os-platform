// @vitest-environment jsdom
import type { CompanyBankAccount, PayablesDueRowDto } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { choose, click, mountForm, submit } from '@/test/form-interactions';

const mocks = vi.hoisted(() => ({ action: vi.fn() }));
vi.mock('../payment-requests/actions', () => ({ createPaymentRequestAction: mocks.action }));
import { DueTable } from './due-table';

const rows: PayablesDueRowDto[] = [1, 2, 3].map((n) => ({
  openItemId: `i${n}`,
  billId: `b${n}`,
  billNumber: `B${n}`,
  vendor: { id: n === 3 ? 'other' : 'v', name: 'Vendor' },
  dueDate: '2026-12-05',
  currency: 'NPR',
  outstanding: '1000.00',
  requested: '300.00',
  payable: n === 1 ? '700.00' : '600.00',
  projectId: null,
  onHold: false,
}));
const accounts: CompanyBankAccount[] = [
  {
    id: 'bank',
    name: 'Operating',
    bankName: 'Test Bank',
    last4: '4321',
    currency: 'NPR',
    status: 'active',
    retiredAt: null,
  },
];
let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.action.mockResolvedValue({ key: 'retry' });
});
afterEach(async () => {
  await mounted?.unmount();
});
const blocked = (button: HTMLButtonElement) =>
  button.disabled || button.getAttribute('aria-disabled') === 'true';
it('W5 choosing bills of one vendor posts one draft request with their payable amounts', async () => {
  mounted = await mountForm(
    <DueTable rows={rows} bankAccounts={accounts} mayRequest idempotencyKey="request-key" />,
  );
  const bill = (n: number) => mounted.container.querySelector(`[aria-label="Select bill B${n}"]`);
  await click(bill(1));
  await click(bill(2));
  const bankOption = Array.from(
    mounted.container.querySelectorAll('input[name="fromBankAccountId"]'),
  ).length;
  expect(bankOption).toBe(1);
  await choose(mounted.container, 'fromBankAccountId', 'Operating · Test Bank ····4321 · NPR');
  const button = mounted.container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(blocked(button)).toBe(false);
  await submit(mounted.container);
  expect(mocks.action).toHaveBeenCalledTimes(1);
  const form = mocks.action.mock.calls[0]![1] as FormData;
  expect(Object.fromEntries(form)).toMatchObject({
    vendorPartyId: 'v',
    currency: 'NPR',
    fromBankAccountId: 'bank',
    lineCount: '2',
    'allocation:0:openItemId': 'i1',
    'allocation:0:amount': '700.00',
    'allocation:1:openItemId': 'i2',
    'allocation:1:amount': '600.00',
  });
  await click(bill(3));
  expect(mounted.container.textContent).toContain('Choose bills of one vendor in one currency.');
  expect(blocked(mounted.container.querySelector('button[type="submit"]')!)).toBe(true);
});
it('a retired or different-currency paying account cannot enable submission', async () => {
  mounted = await mountForm(
    <DueTable
      rows={rows}
      bankAccounts={[{ ...accounts[0]!, status: 'retired' }]}
      mayRequest
      idempotencyKey="k"
    />,
  );
  await click(mounted.container.querySelector('[aria-label="Select bill B1"]'));
  expect(blocked(mounted.container.querySelector('button[type="submit"]')!)).toBe(true);
  expect(mounted.container.textContent).toContain('No company bank account in this currency.');
});
