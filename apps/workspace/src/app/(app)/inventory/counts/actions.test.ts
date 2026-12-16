import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['accountant'], accessToken: 'token' }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve(() => true),
}));

const api = vi.hoisted(() => ({ reviewStockCount: vi.fn() }));
vi.mock('@/lib/api-stock-counts', () => api);

const { reviewCountAction } = await import('./actions');
const { revalidatePath } = await import('next/cache');

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const apiError = (
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
) =>
  new ApiError(status, 'x', {
    error: { code, message, correlationId: 'corr-12345678', ...extra },
  });

function reviewForm(): FormData {
  const form = new FormData();
  form.set('countId', ID);
  form.set('expectedVersion', '2');
  form.set('idempotencyKey', KEY);
  return form;
}

beforeEach(() => vi.clearAllMocks());

describe('stock count actions', () => {
  it('shows the API evidence message', async () => {
    api.reviewStockCount.mockRejectedValue(
      apiError(
        422,
        'evidence_required',
        'Attach the signed count sheet, and wait until it has been checked, before you review a count with differences.',
      ),
    );

    const state = await reviewCountAction({ key: KEY }, reviewForm());

    expect(state.error).toBe(
      'Attach the signed count sheet, and wait until it has been checked, before you review a count with differences.',
    );
    expect(api.reviewStockCount).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      { expectedVersion: 2 },
      KEY,
    );
  });

  it('explains separation of duties when the only counter tries to review', async () => {
    api.reviewStockCount.mockRejectedValue(
      apiError(403, 'forbidden', 'The API blocked this review.', {
        reason: 'separation_of_duties',
      }),
    );

    const state = await reviewCountAction({ key: KEY }, reviewForm());

    expect(state.error).toBe('Someone other than the only counter must review this count.');
  });

  it('revalidates the count detail after review succeeds', async () => {
    api.reviewStockCount.mockResolvedValue({ id: ID, status: 'adjusting' });

    const state = await reviewCountAction({ key: KEY }, reviewForm());

    expect(state.error).toBeUndefined();
    expect(state.saved).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith(`/inventory/counts/${ID}`);
  });
});
