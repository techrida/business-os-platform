import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/inventory/deliveries',
  useSearchParams: () => new URLSearchParams(),
}));
const state = vi.hoisted(() => ({
  grants: ['inventory.stock.read', 'inventory.delivery.prepare'],
  can: vi.fn(),
}));
const api = vi.hoisted(() => ({
  listWarehouses: vi.fn(),
  listDeliveryOrders: vi.fn(),
  getDeliveryPlan: vi.fn(),
  getDeliveryOrder: vi.fn(),
  getDeliveryHold: vi.fn(),
  getSalesOrder: vi.fn(),
  listStockBatches: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ accessToken: 'test' }),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(state.grants),
  hasGrant: (grants: string[], grant: string) => grants.includes(grant),
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(state.can) }));
vi.mock('@/lib/api-warehouses', () => ({ listWarehouses: api.listWarehouses }));
vi.mock('@/lib/api-deliveries', () => ({
  listDeliveryOrders: api.listDeliveryOrders,
  getDeliveryPlan: api.getDeliveryPlan,
  getDeliveryOrder: api.getDeliveryOrder,
  getDeliveryHold: api.getDeliveryHold,
}));
vi.mock('@/lib/api-billing', () => ({ getSalesOrder: api.getSalesOrder }));
vi.mock('@/lib/api-serials', () => ({ listStockBatches: api.listStockBatches }));
vi.mock('@/components/ui/hub-layout', () => ({
  HubLayout: ({
    children,
    title,
    actions,
  }: {
    children: React.ReactNode;
    title?: string;
    actions?: React.ReactNode;
  }) => (
    <main>
      <h1>{title}</h1>
      {actions}
      {children}
    </main>
  ),
  HubDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock('./actions', () => ({
  createDeliveryOrderAction: vi.fn(),
  reserveDeliveryOrderAction: vi.fn(),
  releaseDeliveryOrderAction: vi.fn(),
  cancelDeliveryOrderAction: vi.fn(),
  dispatchDeliveryOrderAction: vi.fn(),
  acknowledgeDeliveryOrderAction: vi.fn(),
}));

const { default: DeliveriesPage } = await import('./page');
const { default: NewPage } = await import('./new/page');
const { default: DetailPage } = await import('./[id]/page');
const ID = '11111111-1111-4111-8111-111111111111';
const LIST_ROW = {
  id: ID,
  number: null,
  salesOrderId: ID,
  salesOrderNumber: 'SO-1',
  customerName: 'Acme',
  warehouseCode: 'W1',
  plannedOn: null,
  status: 'draft',
  lineCount: 1,
  dispatchedAt: null,
};
const delivery = (status: 'draft' | 'reserved' | 'dispatched' | 'delivered' | 'cancelled') => ({
  ...LIST_ROW,
  status,
  customerPartyId: ID,
  projectId: null,
  warehouseId: ID,
  shipTo: { line: 'Street', city: 'Kathmandu', country: 'NP' },
  contactName: null,
  contactPhone: null,
  holdState: status === 'dispatched' || status === 'delivered' ? 'advance_paid' : null,
  dispatchedOn: status === 'dispatched' || status === 'delivered' ? '2026-12-14' : null,
  carrierNote: null,
  acknowledgedAt: status === 'delivered' ? '2026-12-14T09:00:00.000Z' : null,
  receivedByName: status === 'delivered' ? 'Receiver' : null,
  ackDocumentId: null,
  cancelledAt: null,
  cancelReason: null,
  version: 1,
  note: { status: status === 'dispatched' ? 'pending' : 'none' },
  lines: [],
  can: {
    edit: true,
    reserve: status === 'draft',
    release: status === 'reserved',
    cancel: status === 'draft' || status === 'reserved',
    dispatch: status === 'reserved',
    acknowledge: status === 'dispatched',
    openReturn: false,
  },
});
const html = (value: React.ReactElement) => renderToStaticMarkup(value);

beforeEach(() => {
  vi.clearAllMocks();
  state.grants = ['inventory.stock.read', 'inventory.delivery.prepare'];
  state.can.mockImplementation(
    (grant: string) => state.grants.includes(grant) || grant === 'inventory.cost.read',
  );
  api.listWarehouses.mockResolvedValue([]);
  api.listDeliveryOrders.mockResolvedValue({ items: [LIST_ROW], total: 1 });
  api.getDeliveryPlan.mockResolvedValue({
    salesOrderId: ID,
    salesOrderNumber: 'SO-1',
    salesOrderStatus: 'confirmed',
    customerName: 'Acme',
    shipTo: { line: 'Street', city: 'Kathmandu', country: 'NP' },
    lines: [],
  });
  api.getDeliveryOrder.mockResolvedValue(delivery('draft'));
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

describe('W4 delivery order pages', () => {
  it('shows the delivery list columns, row and new action', async () => {
    const output = html(await DeliveriesPage({ searchParams: Promise.resolve({}) }));
    for (const label of [
      'Delivery orders',
      'Number',
      'Sales order',
      'Customer',
      'Lines',
      'Status',
      'Dispatched',
      'New delivery order',
    ])
      expect(output).toContain(label);
    state.grants = ['inventory.stock.read'];
    const reader = html(await DeliveriesPage({ searchParams: Promise.resolve({}) }));
    expect(reader).not.toContain('New delivery order');
  });

  it('uses the empty state and the stock access guard', async () => {
    api.listDeliveryOrders.mockResolvedValue({ items: [], total: 0 });
    expect(html(await DeliveriesPage({ searchParams: Promise.resolve({}) }))).toContain(
      'No delivery orders yet',
    );
    state.grants = [];
    const denied = html(await DeliveriesPage({ searchParams: Promise.resolve({}) }));
    expect(denied).toContain('Your roles do not include stock.');
    expect(api.listDeliveryOrders).toHaveBeenCalledOnce();
  });

  it('reloads from the clamped page when the requested page is beyond the last row', async () => {
    api.listDeliveryOrders
      .mockResolvedValueOnce({ items: [], total: 5 })
      .mockResolvedValueOnce({ items: [LIST_ROW], total: 5 });
    const output = html(
      await DeliveriesPage({ searchParams: Promise.resolve({ page: '99', rows: '10' }) }),
    );
    const offsets = (api.listDeliveryOrders.mock.calls as [unknown, { offset?: number }][]).map(
      (call) => call[1].offset,
    );
    expect(offsets).toEqual([980, 0]);
    expect(output).toContain('SO-1');
  });

  it('offers the sales order chooser, explains non-confirmed orders and fully planned orders', async () => {
    const chooser = html(await NewPage({ searchParams: Promise.resolve({}) }));
    expect(chooser).toContain('Sales order');
    expect(chooser).toContain('Continue');
    api.getDeliveryPlan.mockResolvedValueOnce({ salesOrderStatus: 'draft', salesOrderId: ID });
    expect(html(await NewPage({ searchParams: Promise.resolve({ salesOrderId: ID }) }))).toContain(
      'Only a confirmed sales order can be delivered.',
    );
    api.getDeliveryPlan.mockResolvedValueOnce({
      salesOrderStatus: 'confirmed',
      salesOrderId: ID,
      lines: [{ supplyKind: 'goods', remainingQuantity: '0.0000' }],
    });
    expect(html(await NewPage({ searchParams: Promise.resolve({ salesOrderId: ID }) }))).toContain(
      'Every line of this order is already planned',
    );
  });

  it('shows reserve on a draft and release on a reserved order, without exposing cost to a reader', async () => {
    state.can.mockImplementation((grant: string) => grant !== 'inventory.cost.read');
    let output = html(await DetailPage({ params: Promise.resolve({ id: ID }) }));
    expect(output).toContain('Draft delivery order');
    expect(output).toContain('Reserve stock');
    expect(output).toContain('Reserve');
    expect(output).not.toContain('Cost');
    api.getDeliveryOrder.mockResolvedValue(delivery('reserved'));
    output = html(await DetailPage({ params: Promise.resolve({ id: ID }) }));
    expect(output).toContain('Release');
    expect(output).not.toContain('Reserve stock');
  });
});

describe('W10 delivery dispatch detail page', () => {
  const renderDetail = () => DetailPage({ params: Promise.resolve({ id: ID }) });

  it('shows the hold, released state, dispatch, acknowledgement and note actions', async () => {
    state.can.mockImplementation((permission: string) =>
      [
        'inventory.stock.read',
        'inventory.delivery.dispatch',
        'inventory.delivery.acknowledge',
      ].includes(permission),
    );
    api.getDeliveryOrder.mockResolvedValue({
      ...delivery('reserved'),
      number: 'DO-2083-0001',
      version: 3,
      can: {
        edit: false,
        reserve: false,
        release: false,
        cancel: false,
        dispatch: true,
        acknowledge: false,
        openReturn: false,
      },
    });
    const held = html(await renderDetail());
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
    expect(html(await renderDetail())).toContain('No hold · Released by Rich Moneyworth');
    api.getSalesOrder.mockRejectedValueOnce(new Error('sales order unavailable'));
    expect(html(await renderDetail())).toContain('No hold · Released');

    api.getDeliveryOrder.mockResolvedValue({
      ...delivery('dispatched'),
      number: 'DO-2083-0001',
      version: 3,
      can: {
        edit: false,
        reserve: false,
        release: false,
        cancel: false,
        dispatch: false,
        acknowledge: true,
        openReturn: false,
      },
    });
    const pending = html(await renderDetail());
    expect(pending).toContain('No hold · Advance paid');
    expect(pending).toContain('The delivery note is being prepared.');
    expect(pending).toContain('Try again');
    expect(pending).toContain('Record delivery');
    expect(pending).not.toContain('>Dispatch</button>');

    api.getDeliveryOrder.mockResolvedValue({
      ...delivery('dispatched'),
      number: 'DO-2083-0001',
      version: 3,
      note: { status: 'ready' },
    });
    const ready = html(await renderDetail());
    expect(ready).toContain('Download delivery note');
    expect(ready).toContain(`/inventory/deliveries/${ID}/note`);

    api.getDeliveryOrder.mockResolvedValue({
      ...delivery('cancelled'),
      number: 'DO-2083-0001',
      cancelledAt: '2026-12-14T09:00:00.000Z',
      cancelReason: 'Test',
      version: 3,
    });
    expect(html(await renderDetail())).not.toContain('Delivery hold');

    api.getDeliveryOrder.mockResolvedValue({
      ...delivery('reserved'),
      number: 'DO-2083-0001',
      version: 3,
      can: { ...delivery('reserved').can, dispatch: false },
    });
    expect(html(await renderDetail())).not.toContain('>Dispatch</button>');
  });
});
