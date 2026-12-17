import type { Session } from '@/lib/session';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DELIVERY_STATUS_LABEL, deliveryHeading, quantityText, serialCount } from './model';
import { serialIdsFor } from '@/lib/inventory-serials.server';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const serials = vi.hoisted(() => ({ listStockSerials: vi.fn() }));
vi.mock('@/lib/api-serials', () => serials);

const session = { accessToken: 't' } as Session;
const ITEM = '11111111-1111-4111-8111-111111111111';
const LOCATION = '22222222-2222-4222-8222-222222222222';

const unit = (n: number) => ({
  id: `unit-${n}`,
  serialNo: `SN-${String(n).padStart(3, '0')}`,
});

beforeEach(() => {
  serials.listStockSerials.mockReset();
});

describe('W2 labels, heading, quantities and serial ids', () => {
  it('labels every status and heads a draft delivery order without a number', () => {
    expect(DELIVERY_STATUS_LABEL).toEqual({
      draft: 'Draft',
      reserved: 'Reserved',
      dispatched: 'Dispatched',
      delivered: 'Delivered',
      cancelled: 'Cancelled',
    });
    expect(deliveryHeading({ number: null })).toBe('Draft delivery order');
    expect(deliveryHeading({ number: 'DO-2083-0001' })).toBe('Delivery order DO-2083-0001');
  });

  it('prints a quantity without trailing zeros and counts only whole serial units', () => {
    expect(quantityText('3.0000')).toBe('3');
    expect(quantityText('2.5000')).toBe('2.5');
    expect(serialCount('2.0000')).toBe(2);
    expect(serialCount('2.5000')).toBe(0);
  });

  it('finds a serial number on the second page and names the ones that are missing', async () => {
    serials.listStockSerials.mockImplementation((_session: Session, params: { offset: number }) =>
      Promise.resolve(
        params.offset === 0
          ? { items: Array.from({ length: 100 }, (_, i) => unit(i)), total: 103 }
          : { items: [unit(100), unit(101), unit(102)], total: 103 },
      ),
    );

    expect(
      await serialIdsFor(session, {
        itemId: ITEM,
        locationId: LOCATION,
        serialNos: ['sn-002', 'SN-101', 'GHOST'],
      }),
    ).toEqual({ ids: ['unit-2', 'unit-101'], missing: ['GHOST'] });

    expect(serials.listStockSerials).toHaveBeenCalledTimes(2);
    expect(serials.listStockSerials).toHaveBeenNthCalledWith(1, session, {
      itemId: ITEM,
      locationId: LOCATION,
      status: ['in_stock'],
      limit: 100,
      offset: 0,
    });
    expect(serials.listStockSerials).toHaveBeenNthCalledWith(2, session, {
      itemId: ITEM,
      locationId: LOCATION,
      status: ['in_stock'],
      limit: 100,
      offset: 100,
    });
  });

  it('makes no call when no serial number was posted', async () => {
    expect(
      await serialIdsFor(session, { itemId: ITEM, locationId: LOCATION, serialNos: [] }),
    ).toEqual({ ids: [], missing: [] });
    expect(serials.listStockSerials).not.toHaveBeenCalled();
  });
});
