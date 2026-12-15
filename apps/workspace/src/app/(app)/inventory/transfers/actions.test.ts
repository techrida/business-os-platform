import { ApiError } from '@/lib/api';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  createStockTransfer: vi.fn(),
  dispatchStockTransfer: vi.fn(),
  receiveStockTransfer: vi.fn(),
  cancelStockTransfer: vi.fn(),
  getStockTransfer: vi.fn(),
}));
vi.mock('@/lib/api-stock-transfers', () => api);

const stock = vi.hoisted(() => ({ listStockBatches: vi.fn(), listStockSerials: vi.fn() }));
vi.mock('@/lib/api-serials', () => stock);

const { createStockTransferAction, receiveStockTransferAction } = await import('./actions');

const FROM_WAREHOUSE = '11111111-1111-4111-8111-111111111111';
const TO_WAREHOUSE = '22222222-2222-4222-8222-222222222222';
const ITEM = '33333333-3333-4333-8333-333333333333';
const FROM = '44444444-4444-4444-8444-444444444444';
const TO = '55555555-5555-4555-8555-555555555555';
const TRANSFER = '66666666-6666-4666-8666-666666666666';
const LINE = '77777777-7777-4777-8777-777777777777';
const LINE_2 = '88888888-8888-4888-8888-888888888888';
const KEY = '99999999-9999-4999-8999-999999999999';
const ROW = 'row-1';
const previous = { key: KEY };

const apiError = (status: number, code: string, message: string) =>
  new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678' },
  });

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function createFields(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    fromWarehouseId: FROM_WAREHOUSE,
    toWarehouseId: TO_WAREHOUSE,
    dispatchedOn: '2083-02-10',
    note: '',
    intent: 'draft',
    rowKeys: ROW,
    [`item.${ROW}`]: ITEM,
    [`from.${ROW}`]: FROM,
    [`to.${ROW}`]: TO,
    [`qty.${ROW}`]: '2',
    idempotencyKey: KEY,
    ...overrides,
  };
}

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: TRANSFER,
    number: 'TRF-2083-00001',
    version: 1,
    status: 'dispatched',
    lines: [
      { id: LINE, toLocationId: null },
      { id: LINE_2, toLocationId: null },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  stock.listStockBatches.mockReset().mockResolvedValue({ items: [], total: 0 });
  stock.listStockSerials.mockReset().mockResolvedValue({ items: [], total: 0 });
});

describe('W3 create and receive validate transfer forms', () => {
  it('requires at least one line', async () => {
    const out = await createStockTransferAction(
      previous,
      form({
        fromWarehouseId: FROM_WAREHOUSE,
        toWarehouseId: TO_WAREHOUSE,
        rowKeys: '',
        idempotencyKey: KEY,
      }),
    );
    expect(out.errors?.form).toBe('Add at least one line.');
    expect(api.createStockTransfer).not.toHaveBeenCalled();
  });

  it('requires a destination for a same-warehouse line', async () => {
    const out = await createStockTransferAction(
      previous,
      form(
        createFields({
          toWarehouseId: FROM_WAREHOUSE,
          [`to.${ROW}`]: '',
        }),
      ),
    );
    expect(out.errors?.[`${ROW}.to`]).toBe('Choose a to location.');
    expect(api.createStockTransfer).not.toHaveBeenCalled();
  });

  it('rejects a destination equal to the source', async () => {
    const out = await createStockTransferAction(
      previous,
      form(createFields({ [`to.${ROW}`]: FROM })),
    );
    expect(out.errors?.[`${ROW}.to`]).toBe('Choose a different location.');
    expect(api.createStockTransfer).not.toHaveBeenCalled();
  });

  it('saves a draft without dispatching', async () => {
    api.createStockTransfer.mockResolvedValue(view({ status: 'draft', version: 1 }));
    await expect(
      createStockTransferAction(previous, form(createFields({ intent: 'draft' }))),
    ).rejects.toThrow(`REDIRECT /inventory/transfers/${TRANSFER}`);
    expect(api.createStockTransfer).toHaveBeenCalledOnce();
    expect(api.dispatchStockTransfer).not.toHaveBeenCalled();
  });

  it('saves then dispatches when requested, and leaves a draft after a stock refusal', async () => {
    api.createStockTransfer.mockResolvedValue(view({ status: 'draft', version: 1 }));
    api.dispatchStockTransfer.mockRejectedValue(
      apiError(409, 'stock_insufficient', 'Only 1 pcs of CAB is on the shelf.'),
    );
    const out = await createStockTransferAction(
      previous,
      form(createFields({ intent: 'dispatch' })),
    );
    expect(api.createStockTransfer).toHaveBeenCalledOnce();
    expect(api.dispatchStockTransfer).toHaveBeenCalledWith(
      expect.anything(),
      TRANSFER,
      { dispatchedOn: '2083-02-10', expectedVersion: 1 },
      expect.any(String),
    );
    expect(out.error).toBe('Only 1 pcs of CAB is on the shelf. The transfer was saved as a draft.');
  });

  it('requires an arrival location for every receive line', async () => {
    api.getStockTransfer.mockResolvedValue(view());
    const out = await receiveStockTransferAction(
      previous,
      form({
        id: TRANSFER,
        expectedVersion: '2',
        receivedOn: '2083-02-11',
        [`to.${LINE}`]: TO,
        idempotencyKey: KEY,
      }),
    );
    expect(out.errors?.[`${LINE_2}.to`]).toBe('Choose a to location.');
    expect(api.receiveStockTransfer).not.toHaveBeenCalled();
  });

  it('sends every receive line location', async () => {
    api.getStockTransfer.mockResolvedValue(view({ version: 2 }));
    api.receiveStockTransfer.mockResolvedValue(view({ status: 'received', version: 3 }));
    const out = await receiveStockTransferAction(
      previous,
      form({
        id: TRANSFER,
        expectedVersion: '2',
        receivedOn: '2083-02-11',
        [`to.${LINE}`]: TO,
        [`to.${LINE_2}`]: FROM,
        idempotencyKey: KEY,
      }),
    );
    expect(api.receiveStockTransfer).toHaveBeenCalledWith(
      expect.anything(),
      TRANSFER,
      {
        receivedOn: '2083-02-11',
        expectedVersion: 2,
        lines: [
          { lineId: LINE, toLocationId: TO },
          { lineId: LINE_2, toLocationId: FROM },
        ],
      },
      KEY,
    );
    expect(out.done).toBe('Received. Transfer TRF-2083-00001.');
  });
});
