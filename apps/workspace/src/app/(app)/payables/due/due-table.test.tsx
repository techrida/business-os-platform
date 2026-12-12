// @vitest-environment jsdom
// Creating a payment request from the due list (P7 unit F12, test W5): two bills of one vendor post one draft
// request with their payable amounts; a bill of another vendor is refused with its message and a disabled button.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { choose, click, mountForm, submit } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
const actions = vi.hoisted(() => ({ createPaymentRequestAction: vi.fn() }));
vi.mock('../payment-requests/actions', () => actions);

const { DueTable } = await import('./due-table');

const VENDOR_A = '11111111-1111-4111-8111-111111111111';
const VENDOR_B = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = {
  id: '99999999-9999-4999-8999-999999999999',
  name: 'Operating',
  bankName: 'Nabil',
  last4: '4321',
  currency: 'NPR' as const,
  status: 'active' as const,
  retiredAt: null,
};
const BANK_LABEL = 'Operating · Nabil ····4321 · NPR';

const row = (n: number, vendorId: string, vendorName: string, payable: string) => ({
  openItemId: `4444444${n}-4444-4444-8444-444444444444`,
  billId: `3333333${n}-3333-4333-8333-333333333333`,
  billNumber: `BILL-${n}`,
  vendor: { id: vendorId, name: vendorName },
  dueDate: '2026-11-20',
  currency: 'NPR' as const,
  outstanding: payable,
  requested: '0.00',
  payable,
  projectId: null,
  onHold: false,
});

const rows = [
  row(1, VENDOR_A, 'A Co', '600.00'),
  row(2, VENDOR_A, 'A Co', '400.00'),
  row(3, VENDOR_B, 'B Co', '250.00'),
];

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
  actions.createPaymentRequestAction.mockReset();
  actions.createPaymentRequestAction.mockResolvedValue({ key: 'key' });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

const checkbox = (container: HTMLElement, billNumber: string) =>
  container.querySelector(`[role="checkbox"][aria-label="Select bill ${billNumber}"]`);

const submitButton = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === 'Create payment request',
  ) as HTMLButtonElement | undefined;

const mount = async () => {
  mounted = await mountForm(
    <DueTable
      rows={rows}
      bankAccounts={[ACCOUNT]}
      mayRequest
      idempotencyKey="key"
    />,
  );
  return mounted.container;
};

describe('due table', () => {
  it('W5 choosing bills of one vendor posts one draft request with their payable amounts', async () => {
    const container = await mount();
    await click(checkbox(container, 'BILL-1'));
    await click(checkbox(container, 'BILL-2'));
    expect(submitButton(container)?.disabled).toBe(true);
    await choose(container, 'fromBankAccountId', BANK_LABEL);
    expect(submitButton(container)?.disabled).toBe(false);

    await submit(container);
    const [, form] = actions.createPaymentRequestAction.mock.calls[0] as [unknown, FormData];
    expect(Object.fromEntries(form.entries())).toEqual({
      idempotencyKey: 'key',
      vendorPartyId: VENDOR_A,
      currency: 'NPR',
      lineCount: '2',
      'allocation:0:openItemId': rows[0]!.openItemId,
      'allocation:0:amount': '600.00',
      'allocation:1:openItemId': rows[1]!.openItemId,
      'allocation:1:amount': '400.00',
      fromBankAccountId: ACCOUNT.id,
    });

    // A bill of another vendor cannot join the request: the message appears and the button is disabled.
    await mounted?.unmount();
    mounted = undefined;
    document.body.innerHTML = '';
    const other = await mount();
    await click(checkbox(other, 'BILL-1'));
    await click(checkbox(other, 'BILL-3'));
    expect(other.textContent).toContain('Choose bills of one vendor in one currency.');
    expect(submitButton(other)?.disabled).toBe(true);
  });
});
