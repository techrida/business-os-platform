import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn(() => Promise.resolve({ accessToken: 't' })),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
}));
const grantState = vi.hoisted(() => ({
  values: new Map<string, string>([
    ['inventory.reorder.manage', 'all'],
    ['procurement.pr.create', 'all'],
  ]),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(grantState.values),
  hasGrant: (grants: Map<string, string>, permission: string) => grants.has(permission),
}));
const api = vi.hoisted(() => ({ putReorderRule: vi.fn(), raiseReorderPurchaseRequest: vi.fn() }));
vi.mock('@/lib/api-reorder', () => api);

import { raiseReorderRequestAction, saveReorderRuleAction } from './actions';

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const form = (fields: Record<string, string>): FormData => {
  const result = new FormData();
  for (const [key, value] of Object.entries(fields)) result.set(key, value);
  return result;
};

beforeEach(() => {
  vi.resetAllMocks();
  grantState.values = new Map([
    ['inventory.reorder.manage', 'all'],
    ['procurement.pr.create', 'all'],
  ]);
});

describe('reorder actions', () => {
  it('maps a rule conflict to a useful form error', async () => {
    api.putReorderRule.mockRejectedValue(
      new ApiError(409, 'Conflict', {
        error: { code: 'conflict', message: 'Reload the rule.', correlationId: 'corr-12345678' },
      }),
    );
    const result = await saveReorderRuleAction(
      { key: KEY },
      form({
        idempotencyKey: KEY,
        itemId: ID,
        warehouseId: ID,
        minQuantity: '2',
        reorderQuantity: '5',
        active: 'on',
      }),
    );
    expect(result.error).toBe('Reload the rule.');
    expect(api.putReorderRule).toHaveBeenCalledOnce();
  });

  it('creates a purchase request and redirects to it', async () => {
    api.raiseReorderPurchaseRequest.mockResolvedValue({ purchaseRequestId: ID });
    await expect(
      raiseReorderRequestAction(
        { key: KEY },
        form({
          idempotencyKey: KEY,
          alertId: ID,
          requestType: 'goods',
          departmentId: ID,
          costCenterId: ID,
          budgetCode: 'IT-26',
          requiredBy: '2026-12-31',
          currency: 'NPR',
          estimatedUnitPrice: '100.00',
        }),
      ),
    ).rejects.toThrow(`redirect /procurement/requests/${ID}`);
    expect(api.raiseReorderPurchaseRequest).toHaveBeenCalledOnce();
  });
});
