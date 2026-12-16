import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';

const mocks = vi.hoisted(() => ({ listAdvances: vi.fn(), listItems: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-payouts', () => ({ listVendorAdvances: mocks.listAdvances }));
vi.mock('@/lib/api-payables', () => ({ listPaymentRequestItems: mocks.listItems }));
vi.mock('@/lib/display-settings', () => ({
  getNumberSystems: () => Promise.resolve(DEFAULT_NUMBER_SYSTEMS),
}));
vi.mock('./apply-advance-form', () => ({
  ApplyAdvanceForm: ({ bills }: { bills: { openItemId: string; billNumber: string | null }[] }) => (
    <ul aria-label="Bills available for this advance">
      {bills.map((bill) => (
        <li key={bill.openItemId}>{bill.billNumber}</li>
      ))}
    </ul>
  ),
}));

import { VendorAdvancePanel } from './vendor-advance-panel';

const payoutId = '11111111-1111-4111-8111-111111111111';
const vendorId = '22222222-2222-4222-8222-222222222222';
const otherVendorId = '33333333-3333-4333-8333-333333333333';
const advance = {
  openItemId: '44444444-4444-4444-8444-444444444444',
  payoutId,
  payoutNumber: 'PV-0042',
  paidOn: '2026-12-01',
  currency: 'NPR',
  amount: '15000.00',
  outstanding: '15000.00',
  purchaseOrderId: '55555555-5555-4555-8555-555555555555',
  purchaseOrderNumber: 'PO-0042',
};
const session = {} as never;
const payout = { id: payoutId, vendorId } as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listAdvances.mockResolvedValue({ items: [advance], total: 1 });
  mocks.listItems.mockResolvedValue([
    {
      openItemId: '66666666-6666-4666-8666-666666666666',
      vendorPartyId: vendorId,
      currency: 'NPR',
      billNumber: 'BILL-NPR',
      vendorInvoiceNo: 'INV-NPR',
      availableAmount: '20000.00',
    },
    {
      openItemId: '77777777-7777-4777-8777-777777777777',
      vendorPartyId: vendorId,
      currency: 'USD',
      billNumber: 'BILL-USD',
      vendorInvoiceNo: 'INV-USD',
      availableAmount: '200.00',
    },
    {
      openItemId: '88888888-8888-4888-8888-888888888888',
      vendorPartyId: otherVendorId,
      currency: 'NPR',
      billNumber: 'OTHER-VENDOR',
      vendorInvoiceNo: 'INV-OTHER',
      availableAmount: '20000.00',
    },
  ]);
});

const render = async (canApply = true) =>
  renderToStaticMarkup(await VendorAdvancePanel({ session, payout, canApply }));

it('W3 shows the advance facts and offers only this vendor’s bills in its currency', async () => {
  const html = await render();
  for (const text of [
    'Advance',
    '15,000.00',
    'Still open',
    'Purchase order',
    'PO-0042',
    'BILL-NPR',
  ])
    expect(html).toContain(text);
  expect(html).not.toContain('BILL-USD');
  expect(html).not.toContain('OTHER-VENDOR');
  expect(mocks.listItems).toHaveBeenCalledOnce();
});

it('W4 a fully applied advance offers no form', async () => {
  mocks.listAdvances.mockResolvedValue({
    items: [{ ...advance, outstanding: '0.00' }],
    total: 1,
  });
  const html = await render();
  expect(html).toContain('This advance is fully set against bills.');
  expect(html).not.toContain('Bills available for this advance');
  expect(mocks.listItems).not.toHaveBeenCalled();
});
