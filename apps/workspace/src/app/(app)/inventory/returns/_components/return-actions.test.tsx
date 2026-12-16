import type { StockReturnView } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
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

const ID = '11111111-1111-4111-8111-111111111111';

function view(can: Partial<StockReturnView['can']>): StockReturnView {
  return {
    id: ID,
    number: 'RMA-2083-00001',
    kind: 'customer',
    partyId: '22222222-2222-4222-8222-222222222222',
    partyName: 'Acme Returns Pvt. Ltd.',
    sourceNumber: 'DO-T-1',
    status: 'draft',
    reason: 'Damaged',
    createdAt: '2026-12-16T00:00:00.000Z',
    deliveryOrderId: '33333333-3333-4333-8333-333333333333',
    purchaseOrderId: null,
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
});
