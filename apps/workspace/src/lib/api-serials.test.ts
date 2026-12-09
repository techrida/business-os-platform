import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getStockSerial, listStockBatches, listStockSerials } from './api-serials';
import type { Session } from './session';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: mocks.apiFetch,
}));

const session = { accessToken: 't' } as Session;
const ID = '11111111-1111-4111-8111-111111111111';

const serial = {
  id: ID,
  itemId: ID,
  itemCode: 'LAP',
  itemName: 'Laptop',
  serialNo: 'SN-1',
  status: 'in_stock',
  warehouseCode: 'W1',
  locationId: ID,
  locationCode: 'MAIN',
  batchNo: null,
  customerName: null,
  salesOrderNumber: null,
  projectName: null,
  vendorWarrantyUntil: null,
  customerWarrantyUntil: null,
};
const view = {
  ...serial,
  receiptId: null,
  receiptNumber: null,
  vendorId: null,
  vendorName: null,
  customerPartyId: null,
  salesOrderId: null,
  projectId: null,
  deliveryOrderId: null,
  deliveryOrderNumber: null,
  events: [],
};
const batch = {
  id: ID,
  itemId: ID,
  itemCode: 'CEM',
  itemName: 'Cement',
  batchNo: 'B-1',
  expiryOn: null,
  manufacturedOn: null,
  vendorName: null,
  quantity: '3.0000',
};

function answer(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers }));
}

beforeEach(() => {
  mocks.apiFetch.mockReset();
});

describe('builds the serial and batch queries', () => {
  it('builds the serial and batch queries', async () => {
    mocks.apiFetch.mockImplementation(() => answer([serial], { 'x-total-count': '1' }));
    expect(
      await listStockSerials(session, {
        status: ['in_stock', 'reserved'],
        warrantyEndsBy: '2026-12-31',
        limit: 25,
        offset: 0,
      }),
    ).toEqual({ items: [serial], total: 1 });
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/serials?status=in_stock&status=reserved&warrantyEndsBy=2026-12-31&limit=25&offset=0',
    );

    mocks.apiFetch.mockImplementation(() => answer(view));
    expect(await getStockSerial(session, 'a/b')).toEqual(view);
    expect(mocks.apiFetch.mock.calls.at(-1)?.[1]).toBe('/v1/inventory/serials/a%2Fb');

    mocks.apiFetch.mockImplementation(() => answer([batch], { 'x-total-count': '7' }));
    expect(await listStockBatches(session, { limit: 25, offset: 25 })).toEqual({
      items: [batch],
      total: 7,
    });
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/batches?limit=25&offset=25',
    );
  });
});
