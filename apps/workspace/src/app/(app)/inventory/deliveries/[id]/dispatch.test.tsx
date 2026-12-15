import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const state = vi.hoisted(() => ({ can: vi.fn() }));
const api = vi.hoisted(() => ({
  getDeliveryOrder: vi.fn(),
  getDeliveryHold: vi.fn(),
  getSalesOrder: vi.fn(),
  listStockBatches: vi.fn(),
}));

vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ accessToken: 'test' }),
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(state.can) }));
vi.mock('@/lib/api-deliveries', () => ({
  getDeliveryOrder: api.getDeliveryOrder,
  getDeliveryHold: api.getDeliveryHold,
}));
vi.mock('@/lib/api-billing', () => ({ getSalesOrder: api.getSalesOrder }));
vi.mock('@/lib/api-serials', () => ({ listStockBatches: api.listStockBatches }));
vi.mock('../actions', () => ({
  cancelDeliveryOrderAction: vi.fn(),
  releaseDeliveryOrderAction: vi.fn(),
  dispatchDeliveryOrderAction: vi.fn(),
  acknowledgeDeliveryOrderAction: vi.fn(),
}));

const { default: DetailPage } = await import('./page');
const ID = '11111111-1111-4111-8111-111111111111';

function delivery(status: 'reserved' | 'dispatched' | 'cancelled') {
  return {
    id: ID,
    number: 'DO-2083-0001',
    salesOrderId: ID,
    salesOrderNumber: 'SO-1',
    customerPartyId: ID,
    customerName: 'Acme',
    warehouseId: ID,
    warehouseCode: 'W1',
    projectId: null,
    shipTo: { line: 'Street', city: 'Kathmandu', country: 'NP' as const },
    contactName: null,
    contactPhone: null,
    plannedOn: null,
    status,
    holdState: status === 'dispatched' ? ('advance_paid' as const) : null,
    dispatchedOn: status === 'dispatched' ? '2026-12-14' : null,
    dispatchedAt: status === 'dispatched' ? '2026-12-14T09:00:00.000Z' : null,
    dispatchedBy: status === 'dispatched' ? ID : null,
    carrierNote: null,
    acknowledgedAt: null,
    acknowledgedBy: null,
    receivedByName: null,
    ackDocumentId: null,
    cancelledAt: status === 'cancelled' ? '2026-12-14T09:00:00.000Z' : null,
    cancelledBy: status === 'cancelled' ? ID : null,
    cancelReason: status === 'cancelled' ? 'Test' : null,
    version: 3,
    note: { status: status === 'dispatched' ? ('pending' as const) : ('none' as const) },
    lines: [],
    can: {
      edit: false,
      reserve: false,
      release: false,
      cancel: false,
      dispatch: status === 'reserved',
      acknowledge: status === 'dispatched',
      openReturn: false,
    },
  };
}

const html = (value: React.ReactElement) => renderToStaticMarkup(value);
const render = () => DetailPage({ params: Promise.resolve({ id: ID }) });

beforeEach(() => {
  vi.clearAllMocks();
  state.can.mockImplementation((permission: string) =>
    [
      'inventory.stock.read',
      'inventory.delivery.dispatch',
      'inventory.delivery.acknowledge',
    ].includes(permission),
  );
  api.getDeliveryOrder.mockResolvedValue(delivery('reserved'));
  api.getDeliveryHold.mockResolvedValue({
    held: true,
    kind: null,
    reason: 'Waiting for the advance payment or a release',
    releasedBy: null,
    releasedAt: null,
  });
  api.getSalesOrder.mockResolvedValue({ deliveryRelease: { releasedByName: 'Rich Moneyworth' } });
  api.listStockBatches.mockResolvedValue({ items: [], total: 0 });
});

describe('W10 delivery dispatch detail page', () => {
  it('shows the hold, released state, dispatch, acknowledgement and note actions', async () => {
    const held = html(await render());
    expect(held).toContain('Delivery hold');
    expect(held).toContain('This order is on hold');
    expect(held).toContain('Open the sales order');
    expect(held).toContain('Dispatch');

    api.getDeliveryHold.mockResolvedValue({
      held: false,
      kind: 'manual',
      reason: 'Released for test',
      releasedBy: ID,
      releasedAt: '2026-12-14T09:00:00.000Z',
    });
    expect(html(await render())).toContain('No hold · Released by Rich Moneyworth');
    api.getSalesOrder.mockRejectedValueOnce(new Error('sales order unavailable'));
    expect(html(await render())).toContain('No hold · Released');

    api.getDeliveryOrder.mockResolvedValue(delivery('dispatched'));
    const pending = html(await render());
    expect(pending).toContain('No hold · Advance paid');
    expect(pending).toContain('The delivery note is being prepared.');
    expect(pending).toContain('Try again');
    expect(pending).toContain('Record delivery');
    expect(pending).not.toContain('>Dispatch</button>');

    api.getDeliveryOrder.mockResolvedValue({
      ...delivery('dispatched'),
      note: { status: 'ready' },
    });
    const ready = html(await render());
    expect(ready).toContain('Download delivery note');
    expect(ready).toContain(`/inventory/deliveries/${ID}/note`);

    api.getDeliveryOrder.mockResolvedValue(delivery('cancelled'));
    expect(html(await render())).not.toContain('Delivery hold');

    api.getDeliveryOrder.mockResolvedValue({
      ...delivery('reserved'),
      can: { ...delivery('reserved').can, dispatch: false },
    });
    expect(html(await render())).not.toContain('>Dispatch</button>');
  });
});
