// @vitest-environment jsdom
import type { StockReturnView } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

vi.mock('../actions', () => ({
  authoriseReturnAction: vi.fn(),
  receiveReturnAction: vi.fn(),
  cancelReturnAction: vi.fn(),
}));
vi.mock('../vendor-actions', () => ({
  dispatchVendorReturnAction: vi.fn(),
  settleVendorReturnAction: vi.fn(),
}));

import { ReturnActions } from './return-actions';
import { SettleDialog } from './settle-dialog';
import { VendorReturnActions } from './vendor-return-actions';

const ID = '11111111-1111-4111-8111-111111111111';

function view(
  can: Partial<StockReturnView['can']>,
  kind: StockReturnView['kind'] = 'customer',
): StockReturnView {
  return {
    id: ID,
    number: kind === 'vendor' ? 'RTV-2083-00001' : 'RMA-2083-00001',
    kind,
    partyId: '22222222-2222-4222-8222-222222222222',
    partyName: kind === 'vendor' ? 'S35 Test Vendor' : 'Acme Returns Pvt. Ltd.',
    sourceNumber: kind === 'vendor' ? 'PO-T-1' : 'DO-T-1',
    status: 'draft',
    reason: kind === 'vendor' ? 'Wrong colour' : 'Damaged',
    createdAt: '2026-12-16T00:00:00.000Z',
    deliveryOrderId: kind === 'customer' ? '33333333-3333-4333-8333-333333333333' : null,
    purchaseOrderId: kind === 'vendor' ? '33333333-3333-4333-8333-333333333333' : null,
    warehouseId: '44444444-4444-4444-8444-444444444444',
    creditDocumentId: null,
    creditPending: false,
    replacementReceiptId: null,
    receivedOn: null,
    dispatchedOn: null,
    cancelReason: null,
    version: 1,
    lines: [],
    can: {
      authorise: false,
      cancel: false,
      receive: false,
      dispose: false,
      linkCredit: false,
      dispatch: false,
      settle: false,
      ...can,
    },
  };
}

describe('the actions of a return', () => {
  it('shows only the allowed buttons', () => {
    const authorise = renderToStaticMarkup(
      <ReturnActions view={view({ authorise: true, cancel: true })} />,
    );
    expect(authorise).toContain('Authorise');
    expect(authorise).toContain('Cancel');
    expect(authorise).not.toContain('Receive');

    const receive = renderToStaticMarkup(<ReturnActions view={view({ receive: true })} />);
    expect(receive).toContain('Receive');
    expect(receive).not.toContain('Authorise');
    expect(receive).not.toContain('Cancel');

    const none = renderToStaticMarkup(<ReturnActions view={view({})} />);
    expect(none).not.toContain('<button');
    expect(none).not.toContain('Authorise');
    expect(none).not.toContain('Receive');
    expect(none).not.toContain('Cancel');
  });

  it('shows only the allowed vendor buttons', async () => {
    const dispatch = renderToStaticMarkup(
      <VendorReturnActions view={view({ dispatch: true }, 'vendor')} />,
    );
    expect(dispatch).toContain('Dispatch to vendor');
    expect(dispatch).not.toContain('Settle');
    expect(dispatch).not.toContain('Cancel');

    const settle = renderToStaticMarkup(
      <VendorReturnActions view={view({ settle: true }, 'vendor')} />,
    );
    expect(settle).toContain('Settle');
    expect(settle).not.toContain('Dispatch to vendor');

    const cancelAndDispatch = renderToStaticMarkup(
      <VendorReturnActions view={view({ cancel: true, dispatch: true }, 'vendor')} />,
    );
    expect(cancelAndDispatch).toContain('Cancel');
    expect(cancelAndDispatch).toContain('Dispatch to vendor');

    const none = renderToStaticMarkup(<VendorReturnActions view={view({}, 'vendor')} />);
    expect(none).not.toContain('<button');
    expect(none).not.toContain('Dispatch to vendor');
    expect(none).not.toContain('Settle');

    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const mounted = await mountForm(
      <SettleDialog
        returnId={ID}
        version={1}
        options={{ credits: null, receipts: [] }}
        open
        onClose={() => undefined}
      />,
    );
    expect(document.body.textContent).toContain('Ask Finance to link the credit note.');
    await mounted.unmount();
  });
});
