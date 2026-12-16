// @vitest-environment jsdom
import type { StockReturnView } from '@bos/contracts';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../vendor-actions', () => ({
  dispatchVendorReturnAction: vi.fn(),
  settleVendorReturnAction: vi.fn(),
}));
vi.mock('../actions', () => ({ cancelReturnAction: vi.fn() }));

import { SettleDialog } from './settle-dialog';
import { VendorReturnActions } from './vendor-return-actions';

const ID = '11111111-1111-4111-8111-111111111111';

function view(can: Partial<StockReturnView['can']>): StockReturnView {
  return {
    id: ID,
    number: 'RTV-2083-00001',
    kind: 'vendor',
    partyId: '22222222-2222-4222-8222-222222222222',
    partyName: 'S35 Test Vendor',
    sourceNumber: 'PO-T-1',
    status: 'draft',
    reason: 'Wrong colour',
    createdAt: '2026-12-16T00:00:00.000Z',
    deliveryOrderId: null,
    purchaseOrderId: '33333333-3333-4333-8333-333333333333',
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

describe('the actions of a vendor return', () => {
  it('shows only the allowed vendor buttons', async () => {
    const dispatch = renderToStaticMarkup(
      <VendorReturnActions view={view({ dispatch: true })} />,
    );
    expect(dispatch).toContain('Dispatch to vendor');
    expect(dispatch).not.toContain('Settle');
    expect(dispatch).not.toContain('Cancel');

    const settle = renderToStaticMarkup(<VendorReturnActions view={view({ settle: true })} />);
    expect(settle).toContain('Settle');
    expect(settle).not.toContain('Dispatch to vendor');

    const cancelAndDispatch = renderToStaticMarkup(
      <VendorReturnActions view={view({ cancel: true, dispatch: true })} />,
    );
    expect(cancelAndDispatch).toContain('Cancel');
    expect(cancelAndDispatch).toContain('Dispatch to vendor');

    const none = renderToStaticMarkup(<VendorReturnActions view={view({})} />);
    expect(none).not.toContain('<button');
    expect(none).not.toContain('Dispatch to vendor');
    expect(none).not.toContain('Settle');

    const container = document.createElement('div');
    document.body.append(container);
    const { createRoot } = await import('react-dom/client');
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const root = createRoot(container);
    await act(() =>
      Promise.resolve(
        root.render(
          <SettleDialog
            returnId={ID}
            version={1}
            options={{ credits: null, receipts: [] }}
            open
            onClose={() => undefined}
          />,
        ),
      ),
    );
    expect(document.body.textContent).toContain('Ask Finance to link the credit note.');
    await act(() => Promise.resolve(root.unmount()));
    container.remove();
  });
});
