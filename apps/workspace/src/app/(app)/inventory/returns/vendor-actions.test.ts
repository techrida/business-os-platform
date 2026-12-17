import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['procurement'], accessToken: 'token' }),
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
  getVendorReturnSource: vi.fn(),
  createVendorReturn: vi.fn(),
  dispatchVendorReturn: vi.fn(),
  settleVendorReturn: vi.fn(),
}));
vi.mock('@/lib/api-stock-returns', () => api);

const { createVendorReturnAction, dispatchVendorReturnAction } = await import('./vendor-actions');

const ID = '11111111-1111-4111-8111-111111111111';
const PO = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const LINE = '44444444-4444-4444-8444-444444444444';
const MAIN = '55555555-5555-4555-8555-555555555555';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const apiError = (status: number, code: string, message: string) =>
  new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678' },
  });

function form(): FormData {
  const data = new FormData();
  data.set('purchaseOrderId', PO);
  data.set('warehouseId', WAREHOUSE);
  data.set('reason', 'Wrong colour');
  data.set(`lines.${LINE}.place`, `${MAIN}|`);
  data.set(`lines.${LINE}.quantity`, '1');
  data.set('idempotencyKey', KEY);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the vendor return actions', () => {
  it('create redirects to the new return; dispatch reports a conflict as reload', async () => {
    api.createVendorReturn.mockResolvedValue({ id: ID, version: 1, status: 'draft' });

    await expect(createVendorReturnAction({ key: KEY }, form())).rejects.toThrow(
      `redirect /inventory/returns/${ID}`,
    );
    expect(api.createVendorReturn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        purchaseOrderId: PO,
        warehouseId: WAREHOUSE,
        reason: 'Wrong colour',
      }),
      KEY,
    );

    api.dispatchVendorReturn.mockRejectedValue(
      apiError(409, 'conflict', 'This record was changed by someone else; reload it and try again'),
    );
    const conflicted = await dispatchVendorReturnAction(ID, 1, '2026-12-16', KEY);
    expect(conflicted.reload).toBe(true);

    api.dispatchVendorReturn.mockResolvedValue({ id: ID, version: 2, status: 'dispatched' });
    const done = await dispatchVendorReturnAction(ID, 1, '2026-12-16', KEY);
    expect(done.done).toBe('Dispatched to the vendor');
  });
});
