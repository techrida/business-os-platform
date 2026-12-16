// @vitest-environment jsdom
import type { CompanyBankAccount } from '@bos/contracts';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PayoutBatchDetail } from '@/lib/api-payout-batches';
import type { Payout } from '@/lib/api-payouts';
import { click, fill, mountForm } from '@/test/form-interactions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../actions', () => ({
  createPayoutBatchAction: vi.fn(),
  exportPayoutBatchAction: vi.fn(),
  confirmPayoutBatchAction: vi.fn(),
  cancelPayoutBatchAction: vi.fn(),
  setBankFileFormatAction: vi.fn(),
}));
const dialog = vi.hoisted(() => ({ props: vi.fn<(props: Record<string, unknown>) => void>() }));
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

const { ConfirmBatchDialog } = await import('./confirm-batch-dialog');
const { NewBatchDialog } = await import('./new-batch-dialog');
const { BankFileFormatCard } = await import('./bank-file-format-card');

const BATCH = '11111111-1111-4111-8111-111111111111';
const BANK_A = '22222222-2222-4222-8222-222222222222';
const BANK_B = '33333333-3333-4333-8333-333333333333';
const PAYOUT_ONE = '44444444-4444-4444-8444-444444444444';
const PAYOUT_TWO = '55555555-5555-4555-8555-555555555555';
const PAYOUT_THREE = '66666666-6666-4666-8666-666666666666';
const PAYOUT_FOUR = '77777777-7777-4777-8777-777777777777';
const at = '2026-12-06T04:00:00.000Z';

const payout = (id: string, over: Partial<Payout> = {}): Payout => ({
  id,
  number: null,
  seq: null,
  fiscalYear: null,
  payeeKind: 'vendor',
  vendorId: BATCH,
  employeeId: null,
  payrollRunId: null,
  direction: 'pay',
  paymentRequestId: BATCH,
  method: 'bank_transfer',
  fromBankAccountId: BANK_A,
  fromCashAccountId: null,
  payeeBankLast4: '4321',
  currency: 'NPR',
  amount: '400.00',
  paidOn: '2026-12-06',
  bankReference: null,
  chequeId: null,
  status: 'recorded',
  recordedBy: BATCH,
  confirmedBy: null,
  confirmedAt: null,
  soleEligibleReason: null,
  rejectionReason: null,
  reversalReason: null,
  reversedBy: null,
  reversedAt: null,
  fxRate: null,
  fxSource: null,
  fxDate: null,
  amountNpr: null,
  version: 1,
  createdAt: at,
  updatedAt: at,
  payeeName: 'Himal Supplies',
  fromAccountName: 'Operating account',
  recordedByName: 'Asha Rai',
  confirmedByName: null,
  paymentRequestNumber: 'PAY-0042',
  batchId: null,
  batchNumber: null,
  ...over,
});

const batch: PayoutBatchDetail = {
  id: BATCH,
  number: 'PB-2083-00001',
  seq: 1,
  fiscalYear: '2083/84',
  fromBankAccountId: BANK_A,
  currency: 'NPR',
  status: 'exported',
  containsSalary: false,
  exportDocumentId: null,
  exportedAt: at,
  exportedBy: BATCH,
  exportCount: 1,
  totalAmount: '1000.00',
  confirmedBy: null,
  confirmedAt: null,
  createdBy: BATCH,
  version: 2,
  createdAt: at,
  updatedAt: at,
  fromAccountName: 'Operating account',
  payoutCount: 2,
  formatConfirmed: false,
  payouts: [payout(PAYOUT_ONE), payout(PAYOUT_TWO, { amount: '600.00' })],
  payoutIdsWithoutProof: [],
};

const accounts: CompanyBankAccount[] = [
  {
    id: BANK_A,
    name: 'Operating account',
    bankName: 'Nabil Bank',
    last4: '1234',
    currency: 'NPR',
    status: 'active',
    retiredAt: null,
  },
  {
    id: BANK_B,
    name: 'Reserve account',
    bankName: 'Everest Bank',
    last4: '5678',
    currency: 'NPR',
    status: 'active',
    retiredAt: null,
  },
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
  dialog.props.mockClear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === label,
  ) ?? null;

describe('payment batch dialogs', () => {
  it('W5 the confirm dialog has a line per payment and refreshes instead of reloading', async () => {
    mounted = await mountForm(<ConfirmBatchDialog batch={batch} isPreparer={false} />);
    await click(button('Confirm the batch'));
    const open = document.querySelector('[role="dialog"]');
    expect(open).not.toBeNull();
    const labels = Array.from(open!.querySelectorAll('label, legend')).map(
      (label) => label.textContent?.trim() ?? '',
    );
    expect(labels.filter((label) => label.includes('Outcome'))).toHaveLength(2);
    expect(labels.filter((label) => label.includes('Bank reference'))).toHaveLength(2);
    expect(labels.filter((label) => label.includes('Reason it failed'))).toHaveLength(2);
    expect(dialog.props).toHaveBeenLastCalledWith(expect.objectContaining({ refreshOnDone: true }));
  });

  it('W6 the new batch dialog lists only waiting bank transfers of the chosen account', async () => {
    const payouts = [
      payout(PAYOUT_ONE, { fromBankAccountId: BANK_A }),
      payout(PAYOUT_TWO, { fromBankAccountId: BANK_A, method: 'cash' }),
      payout(PAYOUT_THREE, { fromBankAccountId: BANK_B }),
      payout(PAYOUT_FOUR, { fromBankAccountId: BANK_A, batchId: BATCH }),
    ];
    mounted = await mountForm(
      <NewBatchDialog
        payouts={payouts}
        accounts={accounts}
        idempotencyKey={BATCH}
        numberSystems={DEFAULT_NUMBER_SYSTEMS}
      />,
    );
    await click(button('New batch'));
    const checkboxes = () =>
      Array.from(document.querySelectorAll<HTMLInputElement>('input[name="payoutIds"]'));
    expect(checkboxes().map((checkbox) => checkbox.value)).toEqual([PAYOUT_ONE]);
    await fill(document.querySelector('select[name="fromBankAccountId"]'), BANK_B);
    expect(checkboxes().map((checkbox) => checkbox.value)).toEqual([PAYOUT_THREE]);
    expect(dialog.props).toHaveBeenLastCalledWith(expect.objectContaining({ refreshOnDone: true }));
  });

  it('W7 the format card shows its state and refreshes after saving', async () => {
    mounted = await mountForm(<BankFileFormatCard confirmed={false} version={3} />);
    expect(document.body.textContent).toContain('Not confirmed');
    await click(button('Mark as confirmed by the bank'));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(dialog.props).toHaveBeenLastCalledWith(expect.objectContaining({ refreshOnDone: true }));
  });
});
