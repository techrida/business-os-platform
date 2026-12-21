import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

const { requireSection, getPermissionCheck, startStockValuation, revalidatePath } = vi.hoisted(
  () => ({
    requireSection: vi.fn(),
    getPermissionCheck: vi.fn(),
    startStockValuation: vi.fn(),
    revalidatePath: vi.fn(),
  }),
);

vi.mock('server-only', () => ({}));
vi.mock('../guard', () => ({ requireSection }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck }));
vi.mock('@/lib/api-gl-stock-valuation', () => ({ startStockValuation }));
vi.mock('next/cache', () => ({ revalidatePath }));

import { startStockValuationAction } from './actions';

const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const session = { id: 'session' };

function form({ date = '2026-11-01', confirm = 'on' }: { date?: string; confirm?: string } = {}) {
  const data = new FormData();
  data.set('idempotencyKey', KEY);
  data.set('expectedVersion', '1');
  data.set('startDate', date);
  if (confirm) data.set('confirm', confirm);
  return data;
}

beforeEach(() => {
  requireSection.mockReset().mockResolvedValue(session);
  getPermissionCheck.mockReset().mockResolvedValue(() => true);
  startStockValuation.mockReset().mockResolvedValue({ startDate: '2026-11-01' });
  revalidatePath.mockReset();
});

describe('stock valuation action', () => {
  it('W4 checks permission, date and confirmation, then maps API refusals', async () => {
    getPermissionCheck.mockResolvedValue(() => false);
    await expect(startStockValuationAction({ key: KEY }, form())).resolves.toMatchObject({
      key: KEY,
      error: 'Your roles do not include setting the stock valuation date.',
    });
    expect(startStockValuation).not.toHaveBeenCalled();

    getPermissionCheck.mockResolvedValue(() => true);
    await expect(startStockValuationAction({ key: KEY }, form({ date: '' }))).resolves.toEqual({
      key: KEY,
      errors: { startDate: 'Choose the start date.' },
    });
    await expect(startStockValuationAction({ key: KEY }, form({ confirm: '' }))).resolves.toEqual({
      key: KEY,
      errors: { confirm: 'Confirm that the date cannot be changed.' },
    });

    await expect(startStockValuationAction({ key: KEY }, form())).resolves.toMatchObject({
      done: true,
    });
    expect(startStockValuation).toHaveBeenCalledWith(
      session,
      {
        expectedVersion: 1,
        startDate: '2026-11-01',
      },
      KEY,
    );
    expect(revalidatePath).toHaveBeenCalledWith('/settings/stock-valuation');

    startStockValuation.mockRejectedValueOnce(
      new ApiError(409, 'refused', {
        error: {
          code: 'stock_valuation_links_missing',
          message: 'Some item categories have no inventory account',
          correlationId: 'request-1',
          details: { categories: 'C2 Pipes' },
        },
      }),
    );
    await expect(startStockValuationAction({ key: KEY }, form())).resolves.toMatchObject({
      error: 'These item categories need an inventory account first: C2 Pipes.',
      reload: false,
    });

    startStockValuation.mockRejectedValueOnce(
      new ApiError(409, 'refused', {
        error: { code: 'conflict', message: 'Conflict', correlationId: 'request-2' },
      }),
    );
    await expect(startStockValuationAction({ key: KEY }, form())).resolves.toMatchObject({
      error: 'The books changed since you opened this page. Reload the page.',
      reload: true,
    });
  });
});
