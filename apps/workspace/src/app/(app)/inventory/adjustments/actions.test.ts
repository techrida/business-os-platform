import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['accountant'], accessToken: 'token' }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve(() => true),
}));

const api = vi.hoisted(() => ({
  createStockAdjustment: vi.fn(),
  updateStockAdjustment: vi.fn(),
  submitStockAdjustment: vi.fn(),
  discardStockAdjustment: vi.fn(),
  removeStockAdjustmentFile: vi.fn(),
}));
vi.mock('@/lib/api-stock-adjustments', () => api);

const { createAdjustmentAction, submitAdjustmentAction } = await import('./actions');
const { revalidatePath } = await import('next/cache');

const ID = '11111111-1111-4111-8111-111111111111';
const WAREHOUSE = '22222222-2222-4222-8222-222222222222';
const ITEM = '33333333-3333-4333-8333-333333333333';
const LOCATION = '44444444-4444-4444-8444-444444444444';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const apiError = (status: number, code: string, message: string) =>
  new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678' },
  });

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function submitForm(overrides: Record<string, string> = {}): FormData {
  return form({
    adjustmentId: ID,
    expectedVersion: '2',
    idempotencyKey: KEY,
    ...overrides,
  });
}

function adjustmentFields(overrides: Record<string, string> = {}): FormData {
  return form({
    reasonCode: 'found',
    warehouseId: WAREHOUSE,
    'lines.0.itemId': ITEM,
    'lines.0.locationId': LOCATION,
    'lines.0.quantityDelta': '3',
    'lines.0.unitValueNpr': '10',
    idempotencyKey: KEY,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the adjustment actions', () => {
  it('submit passes the version and maps an evidence error', async () => {
    api.submitStockAdjustment.mockRejectedValue(
      apiError(422, 'evidence_required', 'Add at least one file before you submit.'),
    );

    const state = await submitAdjustmentAction({ key: KEY }, submitForm());

    expect(state.error).toBe('Add at least one file before you submit.');
    expect(api.submitStockAdjustment).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { expectedVersion: 2 },
      KEY,
    );
    // A 422 is a final answer: the next click is a new decision, so the key rotates.
    expect(state.key).not.toBe(KEY);
  });

  it('submit revalidates the adjustment when it lands', async () => {
    api.submitStockAdjustment.mockResolvedValue({ id: ID, status: 'pending_approval' });

    const state = await submitAdjustmentAction({ key: KEY }, submitForm());

    expect(state.error).toBeUndefined();
    expect(state.key).not.toBe(KEY);
    expect(revalidatePath).toHaveBeenCalledWith(`/inventory/adjustments/${ID}`);
  });

  it('a 403 says what role is missing', async () => {
    api.submitStockAdjustment.mockRejectedValue(
      apiError(403, 'forbidden', 'The API saw no roles.'),
    );

    const state = await submitAdjustmentAction({ key: KEY }, submitForm());

    expect(state.error).toBe('Your roles do not include stock adjustments.');
  });

  it('create shows contract errors on the fields and never calls the API', async () => {
    const state = await createAdjustmentAction({ key: KEY }, adjustmentFields({ warehouseId: '' }));

    expect(state.fieldErrors?.['warehouseId']).toBeDefined();
    expect(state.key).toBe(KEY);
    expect(api.createStockAdjustment).not.toHaveBeenCalled();
  });

  it('create sends the parsed body with the form key and goes to the new draft', async () => {
    api.createStockAdjustment.mockResolvedValue({ id: ID });

    await expect(createAdjustmentAction({ key: KEY }, adjustmentFields())).rejects.toThrow(
      `redirect /inventory/adjustments/${ID}`,
    );
    expect(api.createStockAdjustment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reasonCode: 'found', warehouseId: WAREHOUSE }),
      KEY,
    );
    expect(revalidatePath).toHaveBeenCalledWith('/inventory/adjustments');
  });
});
