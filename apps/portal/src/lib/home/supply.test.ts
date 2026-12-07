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
const source = SUPPLY_PORTAL_TODOS.find((s) => s.id === 'supply.po-to-answer')!;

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
    samplePoListItem({ id: ANSWERED, number: 'PO-2', acknowledgementState: 'acknowledged' }),
    samplePoListItem({ id: CLOSED, number: 'PO-3', status: 'fully_received' }),
  ]);
});

describe('supply.po-to-answer', () => {
  it('the home page says when an order needs an answer', async () => {
    expect(source.audience).toBe('vendor');
    expect(await source.load(session)).toEqual([
      {
        id: OPEN,
        title: 'Purchase order PO-1 needs your answer',
        href: `/vendor/purchase-orders/${OPEN}`,
        action: 'Answer',
      },
    ]);
  });

  it('shows nothing to a vendor that cannot answer, or when a read fails', async () => {
    m.getVendorOnboarding.mockResolvedValue(sampleOnboarding({ capability: 'read_only' }));
    expect(await source.load(session)).toEqual([]);
    expect(m.listVendorPurchaseOrders).not.toHaveBeenCalled();
    m.getVendorOnboarding.mockResolvedValue(sampleOnboarding({ capability: 'full' }));
    m.listVendorPurchaseOrders.mockRejectedValue(new Error('down'));
    expect(await source.load(session)).toEqual([]);
  });
});
