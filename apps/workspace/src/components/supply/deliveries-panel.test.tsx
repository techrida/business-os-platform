import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ requireStaffSession: vi.fn(), listDeliveryOrders: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api-deliveries', () => ({ listDeliveryOrders: mocks.listDeliveryOrders }));

const { DeliveriesPanel } = await import('./deliveries-panel');
const ORDER = '11111111-1111-4111-8111-111111111111';
const delivery = (id: string, status: string, number: string | null) => ({
  id,
  status,
  number,
  dispatchedAt: null,
});
const markup = (el: React.ReactNode) => renderToStaticMarkup(el);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 'test' });
  mocks.listDeliveryOrders.mockResolvedValue({
    items: [
      delivery('22222222-2222-4222-8222-222222222222', 'draft', null),
      delivery('33333333-3333-4333-8333-333333333333', 'delivered', 'DO-1'),
    ],
    total: 2,
  });
});

describe('W5 deliveries panel', () => {
  it('lists the order deliveries and links to a new one', async () => {
    const html = markup(await DeliveriesPanel({ salesOrderId: ORDER, can: () => true }));
    expect(html).toContain('Deliveries');
    expect(html).toContain('Create delivery order');
    expect(html).toContain(`/inventory/deliveries/new?salesOrderId=${ORDER}`);
    expect(html).toContain('Delivery orders for this sales order');
    expect(html).toContain('Dispatched');
    expect(html).toContain('Delivered');
    expect(html).toContain('Yes');
  });

  it('shows an empty state, omits create for a reader and makes no call without stock access', async () => {
    mocks.listDeliveryOrders.mockResolvedValue({ items: [], total: 0 });
    const empty = markup(
      await DeliveriesPanel({
        salesOrderId: ORDER,
        can: (permission) => permission === 'inventory.stock.read',
      }),
    );
    expect(empty).toContain('No delivery orders yet');
    expect(empty).not.toContain('Create delivery order');
    mocks.listDeliveryOrders.mockClear();
    mocks.requireStaffSession.mockClear();
    expect(await DeliveriesPanel({ salesOrderId: ORDER, can: () => false })).toBeNull();
    expect(mocks.listDeliveryOrders).not.toHaveBeenCalled();
    expect(mocks.requireStaffSession).not.toHaveBeenCalled();
  });
});
