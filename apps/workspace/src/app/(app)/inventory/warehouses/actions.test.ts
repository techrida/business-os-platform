import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['operations_head'] } as Session;
const guard = vi.hoisted(() => ({ requireWarehouseAccess: vi.fn() }));
vi.mock('./guard', () => guard);
const api = vi.hoisted(() => ({
  createWarehouse: vi.fn(),
  updateWarehouse: vi.fn(),
  retireWarehouse: vi.fn(),
  createWarehouseLocation: vi.fn(),
  updateWarehouseLocation: vi.fn(),
}));
vi.mock('@/lib/api-warehouses', () => api);

const {
  changeLocationStatusAction,
  createLocationAction,
  createWarehouseAction,
  retireWarehouseAction,
  updateLocationAction,
  updateWarehouseAction,
} = await import('./actions');
const { DUPLICATE_LOCATION_CODE, DUPLICATE_WAREHOUSE_CODE } = await import('./copy');
const { IDLE } = await import('../../settings/action-state');

const ID = '11111111-1111-4111-8111-111111111111';
const LOC = '22222222-2222-4222-8222-222222222222';

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const row = { id: ID, code: 'WH1', name: 'One' };

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireWarehouseAccess.mockResolvedValue(session);
  api.createWarehouse.mockResolvedValue(row);
  api.updateWarehouse.mockResolvedValue(row);
  api.retireWarehouse.mockResolvedValue(row);
  api.createWarehouseLocation.mockResolvedValue({ id: LOC, code: 'S1' });
  api.updateWarehouseLocation.mockResolvedValue({ id: LOC, code: 'S1' });
});

describe('warehouse inventory actions', () => {
  it('sends the warehouse with or without an address, maps a used code to the code field, and re-checks the section', async () => {
    const noAddress = await createWarehouseAction(
      IDLE,
      form({ code: 'WH1', name: 'One', line: '', city: '', country: 'NP' }),
    );
    expect(noAddress.status).toBe('ok');
    expect(api.createWarehouse).toHaveBeenCalledWith(
      session,
      { code: 'WH1', name: 'One' },
      expect.any(String),
    );

    api.createWarehouse.mockClear();
    const halfAddress = await createWarehouseAction(
      IDLE,
      form({ code: 'WH1', name: 'One', line: 'Street 1', city: '', country: 'NP' }),
    );
    expect(halfAddress.fieldErrors?.city).toBe('Enter the city.');
    expect(api.createWarehouse).not.toHaveBeenCalled();

    api.createWarehouse.mockRejectedValue(
      new ApiError(409, 'POST failed', {
        error: {
          code: 'conflict',
          message: 'A warehouse with this code already exists in this company',
          correlationId: 'c',
        },
      }),
    );
    const used = await createWarehouseAction(
      IDLE,
      form({ code: 'WH1', name: 'One', line: '', city: '', country: 'NP' }),
    );
    expect(used.fieldErrors?.code).toBe(DUPLICATE_WAREHOUSE_CODE);

    await updateWarehouseAction(
      IDLE,
      form({ id: ID, expectedVersion: '2', name: 'One', line: '', city: '', country: 'NP' }),
    );
    expect(api.updateWarehouse).toHaveBeenCalledWith(
      session,
      ID,
      { name: 'One', address: null, expectedVersion: 2 },
      expect.any(String),
    );
    await retireWarehouseAction(ID, 2);
    await createLocationAction(IDLE, form({ warehouseId: ID, code: 'S1', name: 'Shelf' }));
    await updateLocationAction(
      IDLE,
      form({ warehouseId: ID, locationId: LOC, expectedVersion: '1', name: 'Shelf' }),
    );
    await changeLocationStatusAction(ID, LOC, 'retired', 1);

    expect(guard.requireWarehouseAccess).toHaveBeenCalledTimes(8);
    for (const call of guard.requireWarehouseAccess.mock.calls) {
      expect(call[0]).toBe('/inventory/warehouses');
    }
  });

  it('puts only a used code under the code field, not a warehouse retired meanwhile', async () => {
    api.createWarehouseLocation.mockRejectedValue(
      new ApiError(409, 'POST failed', {
        error: {
          code: 'invalid_transition',
          message: 'This warehouse is retired',
          correlationId: 'c',
        },
      }),
    );
    const retired = await createLocationAction(
      IDLE,
      form({ warehouseId: ID, code: 'S1', name: 'Shelf' }),
    );
    expect(retired.status).toBe('error');
    expect(retired.fieldErrors?.code).toBeUndefined();
    expect(retired.message).toBe('This warehouse is retired');

    api.createWarehouseLocation.mockRejectedValue(
      new ApiError(409, 'POST failed', {
        error: {
          code: 'conflict',
          message: 'A location with this code already exists in this warehouse',
          correlationId: 'c',
        },
      }),
    );
    const used = await createLocationAction(
      IDLE,
      form({ warehouseId: ID, code: 'S1', name: 'Shelf' }),
    );
    expect(used.fieldErrors?.code).toBe(DUPLICATE_LOCATION_CODE);
  });
});
