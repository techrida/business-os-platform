import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleOnboarding, samplePoListItem } from '@/components/vendor/vendor-fixtures';
import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getVendorOnboarding: vi.fn(),
  listVendorPurchaseOrders: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api.vendor', () => ({
  getVendorOnboarding: m.getVendorOnboarding,
  listVendorPurchaseOrders: m.listVendorPurchaseOrders,
}));

const { SUPPLY_PORTAL_TODOS } = await import('./supply');
const source = SUPPLY_PORTAL_TODOS.find((s) => s.id === 'supply.purchase-orders-to-acknowledge')!;

const session = { orgKind: 'vendor' } as Session;
const OPEN = '11111111-1111-4111-8111-111111111111';
const ANSWERED = '22222222-2222-4222-8222-222222222222';
const CLOSED = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  m.getVendorOnboarding.mockReset();
  m.listVendorPurchaseOrders.mockReset();
  m.getVendorOnboarding.mockResolvedValue(sampleOnboarding({ capability: 'full' }));
  m.listVendorPurchaseOrders.mockResolvedValue([
    samplePoListItem({ id: OPEN, number: 'PO-1' }),
    samplePoListItem({
      id: '44444444-4444-4444-8444-444444444444',
      number: 'PO-4',
      status: 'partially_received',
    }),
    samplePoListItem({ id: ANSWERED, number: 'PO-2', acknowledgementState: 'acknowledged' }),
    samplePoListItem({ id: CLOSED, number: 'PO-3', status: 'fully_received' }),
  ]);
});

describe('supply.purchase-orders-to-acknowledge', () => {
  it('lists each awaiting issued order once with the acknowledge action and no due date', async () => {
    expect(source.audience).toBe('vendor');
    const items = await source.load(session);
    expect(items).toEqual([
      {
        id: OPEN,
        title: 'Purchase order PO-1 needs your answer',
        href: `/vendor/purchase-orders/${OPEN}`,
        action: 'Acknowledge',
        dueOn: null,
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        title: 'Purchase order PO-4 needs your answer',
        href: '/vendor/purchase-orders/44444444-4444-4444-8444-444444444444',
        action: 'Acknowledge',
        dueOn: null,
      },
    ]);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(m.getVendorOnboarding).toHaveBeenCalledTimes(1);
    expect(m.listVendorPurchaseOrders).toHaveBeenCalledTimes(1);
  });

  it('keeps the full-capability gate and returns no item when a read fails', async () => {
    m.getVendorOnboarding.mockResolvedValue(sampleOnboarding({ capability: 'read_only' }));
    expect(await source.load(session)).toEqual([]);
    expect(m.listVendorPurchaseOrders).not.toHaveBeenCalled();
    m.getVendorOnboarding.mockResolvedValue(sampleOnboarding({ capability: 'full' }));
    m.listVendorPurchaseOrders.mockRejectedValue(new Error('down'));
    expect(await source.load(session)).toEqual([]);
  });
});
