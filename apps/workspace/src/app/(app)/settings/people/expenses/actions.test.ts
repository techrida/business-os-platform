import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['finance'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  createExpenseCategory: vi.fn(),
  updateExpenseCategory: vi.fn(),
  createExpenseLimit: vi.fn(),
  updateExpenseLimit: vi.fn(),
  putSetting: vi.fn(),
}));
vi.mock('@/lib/api-expenses', () => ({
  createExpenseCategory: api.createExpenseCategory,
  updateExpenseCategory: api.updateExpenseCategory,
  createExpenseLimit: api.createExpenseLimit,
  updateExpenseLimit: api.updateExpenseLimit,
}));
vi.mock('@/lib/api-admin', () => ({ putSetting: api.putSetting }));

const { createCategoryAction, saveBandsAction } = await import('./actions');
const { IDLE } = await import('../../action-state');
const { CATEGORY_NAME_TAKEN } = await import('@/components/people/labels/expenses');

const ACCOUNT = '00000000-0000-4000-8000-0000000000ac';
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('expense setup actions', () => {
  it('a taken category name and a low Founder band are refused', async () => {
    api.createExpenseCategory.mockRejectedValue(
      new ApiError(409, 'POST /v1/expenses/categories failed with 409', {
        error: {
          code: 'expense_category_name_taken',
          message: 'An active category already has this name.',
          correlationId: 'c1',
        },
      }),
    );
    const taken = await createCategoryAction(
      IDLE,
      form({ name: 'Travel', expenseAccountId: ACCOUNT, receiptRequired: 'on' }),
    );
    expect(guard.requireSection).toHaveBeenCalledWith('people.expense-setup');
    expect(api.createExpenseCategory).toHaveBeenCalledWith(session, {
      name: 'Travel',
      expenseAccountId: ACCOUNT,
      receiptRequired: true,
      receiptExemptBelowNpr: null,
    });
    expect(taken.status).toBe('error');
    expect(taken.fieldErrors?.name).toBe(CATEGORY_NAME_TAKEN);
    expect(cache.revalidatePath).not.toHaveBeenCalled();

    const bands = await saveBandsAction(
      IDLE,
      form({
        management: '200000',
        founder: '100000',
        managementVersion: '',
        founderVersion: '',
      }),
    );
    expect(bands).toMatchObject({
      status: 'error',
      message: 'The Founder amount must be at least the Management amount.',
    });
    expect(api.putSetting).not.toHaveBeenCalled();
  });
});
