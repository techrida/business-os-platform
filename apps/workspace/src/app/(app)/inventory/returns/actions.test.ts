import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['sales'], accessToken: 'token' }),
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
  listStockReturns: vi.fn(),
  getStockReturn: vi.fn(),
  createCustomerReturn: vi.fn(),
  authoriseStockReturn: vi.fn(),
  cancelStockReturn: vi.fn(),
  receiveCustomerReturn: vi.fn(),
  disposeStockReturnLine: vi.fn(),
  linkStockReturnCredit: vi.fn(),
}));
vi.mock('@/lib/api-stock-returns', () => api);

const { createCustomerReturnAction } = await import('./actions');
const { revalidatePath } = await import('next/cache');

const ID = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const apiError = (status: number, code: string, message: string) =>
  new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678' },
  });

function form(overrides: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set('deliveryOrderId', ORDER);
  data.set('reason', 'Damaged box');
  data.set(`lines.${LINE}.quantity`, '1');
  data.set('intent', 'authorise');
  data.set('idempotencyKey', KEY);
  for (const [name, value] of Object.entries(overrides)) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the customer return actions', () => {
  it('create then authorise, and keep the draft when authorise fails', async () => {
    api.createCustomerReturn.mockResolvedValue({ id: ID, version: 1, status: 'draft' });
    api.authoriseStockReturn.mockRejectedValue(
      apiError(422, 'over_return', 'The return is more than the quantity that was moved'),
    );

    await expect(createCustomerReturnAction({ key: KEY }, form())).rejects.toThrow(
      `redirect /inventory/returns/${ID}?error=${encodeURIComponent(
        'The return is more than the quantity that was moved',
      )}`,
    );
    expect(api.createCustomerReturn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ deliveryOrderId: ORDER, reason: 'Damaged box' }),
      KEY,
    );
    expect(api.authoriseStockReturn).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { expectedVersion: 1 },
      expect.any(String),
    );
    expect(revalidatePath).toHaveBeenCalledWith('/inventory/returns');
  });

  it('create then authorise goes to the return when both land', async () => {
    api.createCustomerReturn.mockResolvedValue({ id: ID, version: 1, status: 'draft' });
    api.authoriseStockReturn.mockResolvedValue({ id: ID, version: 2, status: 'authorised' });

    await expect(createCustomerReturnAction({ key: KEY }, form())).rejects.toThrow(
      `redirect /inventory/returns/${ID}`,
    );
    expect(api.authoriseStockReturn).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { expectedVersion: 1 },
      expect.any(String),
    );
  });
});
