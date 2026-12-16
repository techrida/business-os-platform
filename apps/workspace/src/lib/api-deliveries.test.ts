import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getDeliveryOrder,
  getDeliveryHold,
  getDeliveryPlan,
  issueDeliveryNoteLink,
  dispatchDeliveryOrder,
  acknowledgeDeliveryOrder,
  listDeliveryOrders,
  reserveDeliveryOrder,
} from './api-deliveries';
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
const SOLINE = '22222222-2222-4222-8222-222222222222';
const ITEM = '33333333-3333-4333-8333-333333333333';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const BASE = '/v1/inventory/delivery-orders';
const SHIP_TO = { line: 'Kalimati', city: 'Kathmandu', country: 'NP' };

const listItem = {
  id: ID,
  number: 'DO-2083-0001',
  salesOrderId: SOLINE,
  salesOrderNumber: 'SO-2083-0007',
  customerName: 'Himalayan Traders',
  warehouseCode: 'W1',
  plannedOn: '2026-12-15',
  status: 'draft',
  lineCount: 2,
  dispatchedAt: null,
};

const line = {
  id: SOLINE,
  lineNo: 1,
  salesOrderLineId: ITEM,
  description: 'Laptop',
  itemId: ITEM,
  itemCode: 'LAP',
  itemName: 'Laptop',
  tracking: 'serial',
  unitCode: 'pcs',
  quantity: '2.0000',
  orderedQuantity: '2.0000',
  undeliveredQuantity: '2.0000',
  locationId: null,
  locationCode: null,
  batchId: null,
  batchNo: null,
  serials: [],
  warrantyMonths: 12,
};

const view = {
  id: ID,
  number: 'DO-2083-0001',
  salesOrderId: SOLINE,
  salesOrderNumber: 'SO-2083-0007',
  customerName: 'Himalayan Traders',
  warehouseCode: 'W1',
  plannedOn: '2026-12-15',
  status: 'draft',
  dispatchedAt: null,
  customerPartyId: ITEM,
  projectId: null,
  warehouseId: ITEM,
  shipTo: SHIP_TO,
  contactName: null,
  contactPhone: null,
  holdState: null,
  dispatchedOn: null,
  carrierNote: null,
  acknowledgedAt: null,
  receivedByName: null,
  ackDocumentId: null,
  cancelledAt: null,
  cancelReason: null,
  version: 1,
  note: { status: 'none' },
  lines: [line],
  can: {
    edit: true,
    reserve: true,
    release: false,
    cancel: true,
    dispatch: false,
    acknowledge: false,
    openReturn: false,
  },
};
const viewBody = view;

const plan = {
  salesOrderId: SOLINE,
  salesOrderNumber: 'SO-2083-0007',
  salesOrderStatus: 'confirmed',
  customerName: 'Himalayan Traders',
  shipTo: SHIP_TO,
  lines: [
    {
      salesOrderLineId: ITEM,
      lineNo: 1,
      description: 'Laptop',
      catalogItemId: ITEM,
      supplyKind: 'goods',
      uom: 'pcs',
      orderedQuantity: '4.0000',
      plannedQuantity: '1.0000',
      dispatchedQuantity: '0.0000',
      remainingQuantity: '3.0000',
    },
  ],
};

function answer(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers }));
}

beforeEach(() => {
  mocks.apiFetch.mockReset();
});

describe('W1 builds the delivery order requests', () => {
  it('lists with repeated status filters and reads the match count', async () => {
    mocks.apiFetch.mockImplementation(() => answer([listItem], { 'x-total-count': '1' }));
    expect(
      await listDeliveryOrders(session, {
        status: ['draft', 'reserved'],
        salesOrderId: SOLINE,
        limit: 25,
        offset: 0,
      }),
    ).toEqual({ items: [listItem], total: 1 });
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(
      session,
      `${BASE}?status=draft&status=reserved&salesOrderId=${SOLINE}&limit=25&offset=0`,
    );
  });

  it('asks the plan route by sales order number and reads one order by an encoded id', async () => {
    mocks.apiFetch.mockImplementation(() => answer(plan));
    expect(await getDeliveryPlan(session, { salesOrderNumber: 'SO 1' })).toEqual(plan);
    expect(mocks.apiFetch.mock.calls.at(-1)?.[1]).toBe(`${BASE}/plan?salesOrderNumber=SO+1`);

    mocks.apiFetch.mockImplementation(() => answer(viewBody));
    expect(await getDeliveryOrder(session, 'a/b')).toEqual(viewBody);
    expect(mocks.apiFetch.mock.calls.at(-1)?.[1]).toBe(`${BASE}/a%2Fb`);
  });

  it('reserves with a POST, the same key in the header and the body as JSON', async () => {
    const body = {
      lines: [{ lineId: SOLINE, locationId: ITEM, serialIds: [ITEM] }],
      expectedVersion: 1,
    };
    mocks.apiFetch.mockImplementation(() => answer(viewBody));
    expect(await reserveDeliveryOrder(session, ID, body, KEY)).toEqual(viewBody);
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(session, `${BASE}/${ID}/reserve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
      body: JSON.stringify(body),
    });
  });

  it('reads the hold and the generated delivery note with typed GET calls', async () => {
    const gate = {
      held: false,
      kind: 'manual',
      reason: 'Released for delivery',
      releasedBy: ID,
      releasedAt: '2026-12-05T10:00:00.000Z',
    } as const;
    mocks.apiFetch.mockImplementation(() => answer(gate));
    expect(await getDeliveryHold(session, ID)).toEqual(gate);
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(session, `${BASE}/${ID}/hold`, undefined);

    const signedLink = { url: '/v1/files/one-time-token', expiresAt: '2026-12-05T10:01:00.000Z' };
    mocks.apiFetch.mockImplementation(() => answer(signedLink));
    expect(await issueDeliveryNoteLink(session, ID)).toEqual(signedLink);
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(session, `${BASE}/${ID}/pdf`, undefined);
  });

  it('dispatches and acknowledges with an idempotency key and JSON body', async () => {
    const dispatch = { expectedVersion: 1, dispatchedOn: '2026-12-05', carrierNote: 'Van 3' };
    mocks.apiFetch.mockImplementation(() => answer(viewBody));
    expect(await dispatchDeliveryOrder(session, ID, dispatch, KEY)).toEqual(viewBody);
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(session, `${BASE}/${ID}/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
      body: JSON.stringify(dispatch),
    });

    const acknowledgement = {
      expectedVersion: 2,
      receivedByName: 'QA Receiver',
      ackDocumentId: ITEM,
    };
    mocks.apiFetch.mockImplementation(() => answer(viewBody));
    expect(await acknowledgeDeliveryOrder(session, ID, acknowledgement, KEY)).toEqual(viewBody);
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(session, `${BASE}/${ID}/acknowledge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': KEY },
      body: JSON.stringify(acknowledgement),
    });
  });
});
