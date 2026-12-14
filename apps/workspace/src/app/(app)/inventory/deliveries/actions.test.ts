import { ApiError } from '@/lib/api';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['warehouse'] }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

const api = vi.hoisted(() => ({
  createDeliveryOrder: vi.fn(),
  getDeliveryOrder: vi.fn(),
  reserveDeliveryOrder: vi.fn(),
  releaseDeliveryOrder: vi.fn(),
  cancelDeliveryOrder: vi.fn(),
}));
vi.mock('@/lib/api-deliveries', () => api);

const serials = vi.hoisted(() => ({ listStockSerials: vi.fn() }));
vi.mock('@/lib/api-serials', () => serials);

const { createDeliveryOrderAction, reserveDeliveryOrderAction } = await import('./actions');

const ORDER = '11111111-1111-4111-8111-111111111111';
const WH = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const SOLINE_1 = '44444444-4444-4444-8444-444444444441';
const SOLINE_2 = '44444444-4444-4444-8444-444444444442';
const ITEM_LAP = '55555555-5555-4555-8555-555555555551';
const ITEM_CAB = '55555555-5555-4555-8555-555555555552';
const SERIAL_LINE = '66666666-6666-4666-8666-666666666666';
const PLAIN_LINE = '77777777-7777-4777-8777-777777777777';
const MAIN = '88888888-8888-4888-8888-888888888888';
const SHELF = '88888888-8888-4888-8888-888888888889';
const CREATED = '99999999-9999-4999-8999-999999999999';
const UNIT_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const UNIT_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const prev = { key: KEY };

const apiError = (status: number, code: string, message: string) =>
  new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678' },
  });

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [name, value] of Object.entries(fields)) f.set(name, value);
  return f;
}

function formAll(entries: readonly (readonly [string, string])[]): FormData {
  const f = new FormData();
  for (const [name, value] of entries) f.append(name, value);
  return f;
}

function line(over: Record<string, unknown> = {}) {
  return {
    id: PLAIN_LINE,
    lineNo: 1,
    salesOrderLineId: SOLINE_1,
    description: 'Laptop',
    itemId: ITEM_LAP,
    itemCode: 'LAP',
    itemName: 'Laptop',
    tracking: 'none',
    unitCode: 'pcs',
    quantity: '1.0000',
    orderedQuantity: '1.0000',
    undeliveredQuantity: '1.0000',
    locationId: null,
    locationCode: null,
    batchId: null,
    batchNo: null,
    serials: [],
    warrantyMonths: null,
    ...over,
  };
}

const serialLine = (over: Record<string, unknown> = {}) =>
  line({ id: SERIAL_LINE, itemId: ITEM_LAP, tracking: 'serial', quantity: '2.0000', ...over });

function order(over: Record<string, unknown> = {}) {
  return {
    id: ORDER,
    number: 'DO-2083-0001',
    salesOrderId: SOLINE_1,
    salesOrderNumber: 'SO-2083-0007',
    customerName: 'Himalayan Traders',
    warehouseCode: 'W1',
    plannedOn: null,
    status: 'draft',
    dispatchedAt: null,
    customerPartyId: CUSTOMER,
    projectId: null,
    warehouseId: WH,
    shipTo: { line: 'Kalimati', city: 'Kathmandu', country: 'NP' },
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
    lines: [line()],
    can: {
      edit: true,
      reserve: true,
      release: false,
      cancel: true,
      dispatch: false,
      acknowledge: false,
      openReturn: false,
    },
    ...over,
  };
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  serials.listStockSerials.mockReset();
  serials.listStockSerials.mockResolvedValue({ items: [], total: 0 });
});

describe('W3 create and reserve check the form, then call the API', () => {
  it('refuses a create with no quantity and keeps the key', async () => {
    const out = await createDeliveryOrderAction(
      prev,
      form({ salesOrderId: SOLINE_1, warehouseId: WH, idempotencyKey: KEY }),
    );
    expect(out.errors?.form).toMatch(/quantity for at least one line/i);
    expect(out.key).toBe(KEY);
    expect(api.createDeliveryOrder).not.toHaveBeenCalled();
  });

  it('refuses a quantity that is not a number before the API', async () => {
    const out = await createDeliveryOrderAction(
      prev,
      form({
        salesOrderId: SOLINE_1,
        warehouseId: WH,
        idempotencyKey: KEY,
        [`qty.${SOLINE_1}`]: 'abc',
        [`item.${SOLINE_1}`]: ITEM_CAB,
      }),
    );
    expect(out.errors?.[`qty.${SOLINE_1}`]).toMatch(/quantity above zero/i);
    expect(api.createDeliveryOrder).not.toHaveBeenCalled();
  });

  it('links an incomplete delivery address to the missing street field', async () => {
    const out = await createDeliveryOrderAction(
      prev,
      form({
        salesOrderId: SOLINE_1,
        warehouseId: WH,
        idempotencyKey: KEY,
        [`qty.${SOLINE_1}`]: '1',
        [`item.${SOLINE_1}`]: ITEM_LAP,
        shipLine: '',
        shipCity: 'Kathmandu',
        shipCountry: 'NP',
      }),
    );
    expect(out.errors?.shipLine).toBe('Enter the street address.');
    expect(api.createDeliveryOrder).not.toHaveBeenCalled();
  });

  it('sends the chosen lines with the form key, then goes to the new delivery order', async () => {
    api.createDeliveryOrder.mockResolvedValue(order({ id: CREATED }));
    await expect(
      createDeliveryOrderAction(
        prev,
        form({
          salesOrderId: SOLINE_1,
          warehouseId: WH,
          idempotencyKey: KEY,
          [`qty.${SOLINE_1}`]: '4',
          [`item.${SOLINE_1}`]: ITEM_CAB,
          [`qty.${SOLINE_2}`]: '0',
          [`item.${SOLINE_2}`]: ITEM_LAP,
        }),
      ),
    ).rejects.toThrow(`REDIRECT /inventory/deliveries/${CREATED}`);

    const body = api.createDeliveryOrder.mock.calls[0]?.[1] as
      { salesOrderId: string; warehouseId: string; lines: unknown[] } | undefined;
    expect(body?.salesOrderId).toBe(SOLINE_1);
    expect(body?.warehouseId).toBe(WH);
    expect(body?.lines).toEqual([{ salesOrderLineId: SOLINE_1, itemId: ITEM_CAB, quantity: '4' }]);
    expect(api.createDeliveryOrder).toHaveBeenCalledWith(expect.anything(), expect.anything(), KEY);
  });

  it('refuses reserve without a location before the API', async () => {
    api.getDeliveryOrder.mockResolvedValue(order());
    const out = await reserveDeliveryOrderAction(
      prev,
      form({ id: ORDER, expectedVersion: '1', idempotencyKey: KEY }),
    );
    expect(out.errors?.[`${PLAIN_LINE}.location`]).toBe('Choose a location.');
    expect(api.reserveDeliveryOrder).not.toHaveBeenCalled();
  });

  it('asks for the serials a line needs, then names one not in stock', async () => {
    api.getDeliveryOrder.mockResolvedValue(
      order({
        lines: [serialLine()],
      }),
    );
    const base: Array<[string, string]> = [
      ['id', ORDER],
      ['expectedVersion', '1'],
      ['idempotencyKey', KEY],
      [`location.${SERIAL_LINE}`, MAIN],
    ];

    const short = await reserveDeliveryOrderAction(
      prev,
      formAll([...base, [`serials.${SERIAL_LINE}`, 'SN-1']]),
    );
    expect(short.errors?.[`${SERIAL_LINE}.serials`]).toBe('Choose 2 serial numbers.');

    serials.listStockSerials.mockResolvedValue({
      items: [{ id: UNIT_1, serialNo: 'SN-1' }],
      total: 1,
    });
    const unknown = await reserveDeliveryOrderAction(
      prev,
      formAll([...base, [`serials.${SERIAL_LINE}`, 'SN-1'], [`serials.${SERIAL_LINE}`, 'SN-X']]),
    );
    expect(unknown.errors?.[`${SERIAL_LINE}.serials`]).toBe(
      'Serial SN-X is not in stock at this location.',
    );
    expect(api.reserveDeliveryOrder).not.toHaveBeenCalled();
  });

  it('shows the API wording for a shortage and rotates the key', async () => {
    api.getDeliveryOrder.mockResolvedValue(order());
    api.reserveDeliveryOrder.mockRejectedValue(
      apiError(409, 'stock_insufficient', 'Only 3 pcs of CAB are on the shelf.'),
    );
    const out = await reserveDeliveryOrderAction(
      prev,
      form({
        id: ORDER,
        expectedVersion: '1',
        idempotencyKey: KEY,
        [`location.${PLAIN_LINE}`]: MAIN,
      }),
    );
    expect(out.error).toBe('Only 3 pcs of CAB are on the shelf.');
    expect(out.key).not.toBe(KEY);
  });

  it('keeps the key when the connection is lost', async () => {
    api.getDeliveryOrder.mockResolvedValue(order());
    api.reserveDeliveryOrder.mockRejectedValue(new Error('fetch failed'));
    const out = await reserveDeliveryOrderAction(
      prev,
      form({
        id: ORDER,
        expectedVersion: '1',
        idempotencyKey: KEY,
        [`location.${PLAIN_LINE}`]: MAIN,
      }),
    );
    expect(out.error).toMatch(/did not respond/i);
    expect(out.key).toBe(KEY);
  });

  it('replays an exact reserve after a lost answer although the units read reserved', async () => {
    const reserved = order({
      status: 'reserved',
      version: 2,
      lines: [
        line({
          id: SERIAL_LINE,
          itemId: ITEM_LAP,
          tracking: 'serial',
          quantity: '2.0000',
          locationId: MAIN,
          locationCode: 'MAIN',
          serials: [
            { id: UNIT_1, serialNo: 'SN-1' },
            { id: UNIT_2, serialNo: 'SN-2' },
          ],
        }),
      ],
    });
    api.getDeliveryOrder.mockResolvedValue(reserved);
    // The units are reserved now, so the in-stock lookup finds neither; the persisted assignment is
    // the only way back to the ids the first request posted.
    serials.listStockSerials.mockResolvedValue({ items: [], total: 0 });
    api.reserveDeliveryOrder.mockResolvedValue(reserved);

    const out = await reserveDeliveryOrderAction(
      prev,
      formAll([
        ['id', ORDER],
        ['expectedVersion', '1'],
        ['idempotencyKey', KEY],
        [`location.${SERIAL_LINE}`, MAIN],
        [`serials.${SERIAL_LINE}`, 'SN-2'],
        [`serials.${SERIAL_LINE}`, 'SN-1'],
      ]),
    );
    expect(out.errors).toBeUndefined();
    expect(out.done).toMatch(/Reserved/i);
    expect(api.reserveDeliveryOrder).toHaveBeenCalledWith(
      expect.anything(),
      ORDER,
      {
        lines: [{ lineId: SERIAL_LINE, locationId: MAIN, serialIds: [UNIT_2, UNIT_1] }],
        expectedVersion: 1,
      },
      KEY,
    );
  });

  it('keeps the key and returns an actionable error when serial lookup fails', async () => {
    api.getDeliveryOrder.mockResolvedValue(order({ lines: [serialLine()] }));
    serials.listStockSerials.mockRejectedValue(new Error('fetch failed'));
    const out = await reserveDeliveryOrderAction(
      prev,
      formAll([
        ['id', ORDER],
        ['expectedVersion', '1'],
        ['idempotencyKey', KEY],
        [`location.${SERIAL_LINE}`, MAIN],
        [`serials.${SERIAL_LINE}`, 'SN-1'],
        [`serials.${SERIAL_LINE}`, 'SN-2'],
      ]),
    );
    expect(out.error).toMatch(/did not respond/i);
    expect(out.key).toBe(KEY);
    expect(api.reserveDeliveryOrder).not.toHaveBeenCalled();
  });

  it('refuses a changed payload after a lost answer instead of done', async () => {
    const reserved = order({
      status: 'reserved',
      version: 2,
      lines: [
        line({
          id: PLAIN_LINE,
          locationId: MAIN,
          locationCode: 'MAIN',
        }),
      ],
    });
    api.getDeliveryOrder.mockResolvedValue(reserved);
    api.reserveDeliveryOrder.mockResolvedValue(reserved);

    const out = await reserveDeliveryOrderAction(
      prev,
      form({
        id: ORDER,
        expectedVersion: '1',
        idempotencyKey: KEY,
        [`location.${PLAIN_LINE}`]: SHELF,
      }),
    );
    expect(out.done).toBeUndefined();
    expect(out.error).toMatch(/changed since you opened/i);
  });

  it('refuses the same serial unit chosen on two lines of the same item, while allowing the same printed serial on different items', async () => {
    const LINE_2 = '66666666-6666-4666-8666-666666666667';
    api.getDeliveryOrder.mockResolvedValueOnce(
      order({
        lines: [
          serialLine({ id: SERIAL_LINE, itemId: ITEM_LAP, quantity: '1.0000' }),
          serialLine({ id: LINE_2, lineNo: 2, itemId: ITEM_LAP, quantity: '1.0000' }),
        ],
      }),
    );
    serials.listStockSerials.mockResolvedValue({
      items: [{ id: UNIT_1, serialNo: 'SN-1' }],
      total: 1,
    });
    const dup = await reserveDeliveryOrderAction(
      prev,
      formAll([
        ['id', ORDER],
        ['expectedVersion', '1'],
        ['idempotencyKey', KEY],
        [`location.${SERIAL_LINE}`, MAIN],
        [`serials.${SERIAL_LINE}`, 'SN-1'],
        [`location.${LINE_2}`, MAIN],
        [`serials.${LINE_2}`, 'SN-1'],
      ]),
    );
    expect(dup.errors?.[`${LINE_2}.serials`]).toBe('Serial SN-1 is listed twice.');
    expect(api.reserveDeliveryOrder).not.toHaveBeenCalled();

    api.getDeliveryOrder.mockResolvedValueOnce(
      order({
        lines: [
          serialLine({ id: SERIAL_LINE, itemId: ITEM_LAP, quantity: '1.0000' }),
          serialLine({ id: LINE_2, lineNo: 2, itemId: ITEM_CAB, quantity: '1.0000' }),
        ],
      }),
    );
    serials.listStockSerials
      .mockResolvedValueOnce({ items: [{ id: UNIT_1, serialNo: 'SHARED-1' }], total: 1 })
      .mockResolvedValueOnce({ items: [{ id: UNIT_2, serialNo: 'SHARED-1' }], total: 1 });
    api.reserveDeliveryOrder.mockResolvedValueOnce(order({ status: 'reserved', version: 2 }));
    const ok = await reserveDeliveryOrderAction(
      prev,
      formAll([
        ['id', ORDER],
        ['expectedVersion', '1'],
        ['idempotencyKey', KEY],
        [`location.${SERIAL_LINE}`, MAIN],
        [`serials.${SERIAL_LINE}`, 'SHARED-1'],
        [`location.${LINE_2}`, MAIN],
        [`serials.${LINE_2}`, 'SHARED-1'],
      ]),
    );
    expect(ok.errors).toBeUndefined();
    expect(ok.done).toMatch(/Reserved/i);
    expect(api.reserveDeliveryOrder).toHaveBeenCalledWith(
      expect.anything(),
      ORDER,
      {
        lines: [
          { lineId: SERIAL_LINE, locationId: MAIN, serialIds: [UNIT_1] },
          { lineId: LINE_2, locationId: MAIN, serialIds: [UNIT_2] },
        ],
        expectedVersion: 1,
      },
      KEY,
    );
  });
});
