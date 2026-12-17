import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listStockTransfers, receiveStockTransfer } from './api-stock-transfers';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: mocks.apiFetch,
}));

const session = { accessToken: 'session-token' } as Session;
const ID = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const BASE = '/v1/inventory/transfers';
const row = {
  id: ID,
  number: 'TRF-2083-00001',
  fromWarehouseCode: 'W1',
  toWarehouseCode: 'W2',
  status: 'dispatched',
  dispatchedOn: '2026-12-15',
  receivedOn: null,
  lineCount: 1,
};
const view = {
  id: ID,
  number: row.number,
  fromWarehouseCode: 'W1',
  toWarehouseCode: 'W2',
  status: 'dispatched',
  dispatchedOn: '2026-12-15',
  receivedOn: null,
  fromWarehouseId: ID,
  toWarehouseId: W2,
  note: null,
  version: 2,
  lines: [
    {
      id: W2,
      lineNo: 1,
      itemId: ID,
      itemCode: 'CAB',
      itemName: 'Cable',
      tracking: 'none',
      unitCode: 'pcs',
      fromLocationId: W2,
      fromLocationCode: 'MAIN',
      toLocationId: null,
      toLocationCode: null,
      batchId: null,
      batchNo: null,
      quantity: '1.0000',
      serials: [],
    },
  ],
  can: { edit: false, dispatch: false, receive: true, cancel: false },
};

function answer(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers }));
}

beforeEach(() => mocks.apiFetch.mockReset());

describe('W1 builds the stock transfer requests', () => {
  it('lists repeated status and warehouse filters and reads the total count', async () => {
    mocks.apiFetch.mockImplementation(() => answer([row], { 'x-total-count': '1' }));
    expect(
      await listStockTransfers(session, {
        status: ['dispatched'],
        warehouseId: [W2],
        limit: 25,
        offset: 0,
      }),
    ).toEqual({ items: [row], total: 1 });
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(
      session,
      `${BASE}?status=dispatched&warehouseId=${W2}&limit=25&offset=0`,
    );
  });

  it('receives with a POST, the idempotency key and the JSON body', async () => {
    const body = {
      receivedOn: '2026-12-15',
      expectedVersion: 2,
      lines: [{ lineId: W2, toLocationId: ID }],
    };
    mocks.apiFetch.mockImplementation(() => answer(view));
    expect(await receiveStockTransfer(session, ID, body, KEY)).toEqual(view);
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(session, `${BASE}/${ID}/receive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
      body: JSON.stringify(body),
    });
  });
});
