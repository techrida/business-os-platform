// @vitest-environment jsdom
import type { CashAccountDto, CompanyBankAccount } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { PaymentRequestDetail } from '@/lib/api-payables';
import { click, mountForm, submit } from '@/test/form-interactions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const recordPaymentAction = vi.hoisted(() => vi.fn());
vi.mock('../actions', () => ({ recordPaymentAction }));
// The real dialog, with the props each render handed it recorded.
const dialog = vi.hoisted(() => ({ props: vi.fn<(p: Record<string, unknown>) => void>() }));
vi.mock('@/components/p2/quotations/action-dialog', async (original) => {
  const actual = await original<typeof import('@/components/p2/quotations/action-dialog')>();
  return {
    ...actual,
    ActionDialog: (props: Parameters<typeof actual.ActionDialog>[0]) => {
      dialog.props(props);
      return actual.ActionDialog(props);
    },
  };
});

const { RecordPaymentDialog } = await import('./record-payment-dialog');

const REQUEST = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const request = {
  id: REQUEST,
  number: 'PAY-0042',
  currency: 'NPR',
  totalAmount: '1000.00',
  fromBankAccountId: ACCOUNT,
  status: 'approved',
  version: 3,
} as unknown as PaymentRequestDetail;
const account: CompanyBankAccount = {
  id: ACCOUNT,
  name: 'Operating account',
  bankName: 'Nabil Bank',
  last4: '1234',
  currency: 'NPR',
  status: 'active',
  retiredAt: null,
};
const cashAccount: CashAccountDto = {
  id: '66666666-6666-4666-8666-666666666666',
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
const secondCashAccount: CashAccountDto = {
  ...cashAccount,
  id: '77777777-7777-4777-8777-777777777777',
  name: 'Travel cash',
};

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
  dialog.props.mockClear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

const button = (text: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text) ?? null;
const option = (text: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (item) => item.textContent?.trim() === text,
  ) ?? null;
async function chooseMethod(dialog: Element, current: string, next: string) {
  const trigger =
    Array.from(dialog.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]')).find(
      (item) => item.textContent?.includes(current),
    ) ?? null;
  await click(trigger);
  await click(option(next));
}

it('W8 the record dialog has its fields and refreshes instead of reloading', async () => {
  mounted = await mountForm(
    <RecordPaymentDialog
      request={request}
      lines={[{ id: LINE, lineNo: 1, label: 'BILL-1', left: '600.00' }]}
      accounts={[account]}
      idempotencyKey="55555555-5555-4555-8555-555555555555"
    />,
  );
  await click(button('Record payment'));
  const open = document.querySelector('[role="dialog"]');
  expect(open).not.toBeNull();
  const labels = Array.from(open!.querySelectorAll('label, legend')).map((l) =>
    l.textContent?.trim(),
  );
  for (const label of ['Paid on', 'From account', 'Method', 'Reference', 'Amount', 'Proof'])
    expect(
      labels.some((text) => text?.startsWith(label)),
      label,
    ).toBe(true);
  // The date picker still posts paidOn as an ISO date, defaulting to today.
  expect(open!.querySelector<HTMLInputElement>('input[name="paidOn"]')?.value).toMatch(
    /^\d{4}-\d{2}-\d{2}$/,
  );
  const amount = open!.querySelector<HTMLInputElement>(`input[name="amount.${LINE}"]`);
  expect(amount?.value).toBe('600.00');
  expect(open!.querySelector('input[type="file"]')?.getAttribute('accept')).toContain(
    'application/pdf',
  );
  expect(document.querySelector('button[type="submit"]')?.textContent).toBe('Record payment');
  expect(dialog.props).toHaveBeenLastCalledWith(
    expect.objectContaining({ refreshOnDone: true, submitLabel: 'Record payment' }),
  );
});

it('switches the payout account and cheque fields with the selected method', async () => {
  mounted = await mountForm(
    <RecordPaymentDialog
      request={request}
      lines={[{ id: LINE, lineNo: 1, label: 'BILL-1', left: '600.00' }]}
      accounts={[account]}
      cashAccounts={[cashAccount, secondCashAccount]}
      idempotencyKey="55555555-5555-4555-8555-555555555555"
    />,
  );
  await click(button('Record payment'));
  const open = document.querySelector('[role="dialog"]')!;
  await chooseMethod(open, 'Bank transfer', 'Cash');
  expect(open.querySelector<HTMLInputElement>('input[name="fromCashAccountId"]')?.value).toBe(
    cashAccount.id,
  );
  expect(open.querySelector('input[name="fromBankAccountId"]')).toBeNull();
  expect(open.textContent).toContain('Cash account');
  const cashAccountTrigger = Array.from(
    open.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
  ).find((item) => item.textContent?.includes(cashAccount.name));
  await click(cashAccountTrigger ?? null);
  await click(option(secondCashAccount.name));
  expect(open.querySelector<HTMLInputElement>('input[name="fromCashAccountId"]')?.value).toBe(
    secondCashAccount.id,
  );

  await chooseMethod(open, 'Cash', 'Cheque');
  expect(open.querySelector('input[name="chequeNo"]')).not.toBeNull();
  expect(open.querySelector('input[name="chequeDate"]')).not.toBeNull();
  expect(open.querySelector('input[name="fromBankAccountId"]')).not.toBeNull();
  expect(open.querySelector('input[name="fromCashAccountId"]')).toBeNull();
});

it('blocks a cash payout when no active account matches the request currency', async () => {
  mounted = await mountForm(
    <RecordPaymentDialog
      request={request}
      lines={[{ id: LINE, lineNo: 1, label: 'BILL-1', left: '600.00' }]}
      accounts={[account]}
      cashAccounts={[]}
      idempotencyKey="55555555-5555-4555-8555-555555555555"
    />,
  );
  await click(button('Record payment'));
  const open = document.querySelector('[role="dialog"]')!;
  await chooseMethod(open, 'Bank transfer', 'Cash');
  expect(open.textContent).toContain('No cash account in NPR.');
  expect(open.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
});

it('BUG-A8 renders chequeDate validation errors under the Cheque date field', async () => {
  recordPaymentAction.mockResolvedValueOnce({
    key: '55555555-5555-4555-8555-555555555555',
    errors: { chequeDate: 'Pick a valid cheque date' },
  });
  mounted = await mountForm(
    <RecordPaymentDialog
      request={request}
      lines={[{ id: LINE, lineNo: 1, label: 'BILL-1', left: '600.00' }]}
      accounts={[account]}
      idempotencyKey="55555555-5555-4555-8555-555555555555"
    />,
  );
  await click(button('Record payment'));
  const open = document.querySelector('[role="dialog"]')!;
  await chooseMethod(open, 'Bank transfer', 'Cheque');
  await submit(open as HTMLElement);

  const chequeNoField = Array.from(open.querySelectorAll('label')).find(
    (l) => l.textContent?.trim() === 'Cheque number',
  )?.parentElement?.parentElement;
  const chequeDateField = Array.from(open.querySelectorAll('label')).find(
    (l) => l.textContent?.trim() === 'Cheque date',
  )?.parentElement?.parentElement;
  expect(chequeNoField?.textContent).not.toContain('Pick a valid cheque date');
  expect(chequeDateField?.textContent).toContain('Pick a valid cheque date');
});
