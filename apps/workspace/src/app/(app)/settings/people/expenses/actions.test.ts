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
  getSetting: vi.fn(),
}));
vi.mock('@/lib/api-expenses', () => ({
  createExpenseCategory: api.createExpenseCategory,
  updateExpenseCategory: api.updateExpenseCategory,
  createExpenseLimit: api.createExpenseLimit,
  updateExpenseLimit: api.updateExpenseLimit,
}));
vi.mock('@/lib/api-admin', () => ({ putSetting: api.putSetting, getSetting: api.getSetting }));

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
  it.each([
    [
      'raise both',
      '200000',
      '300000',
      '400000',
      '500000',
      ['expense.band.founder_npr', 'expense.band.management_npr'],
    ],
    [
      'lower both',
      '400000',
      '500000',
      '200000',
      '300000',
      ['expense.band.management_npr', 'expense.band.founder_npr'],
    ],
  ] as const)(
    'keeps the bands ordered when there is a partial write: %s',
    async (_label, oldManagement, oldFounder, management, founder, keys) => {
      api.getSetting.mockImplementation((_session: Session, key: string) =>
        Promise.resolve({
          key,
          value: key === 'expense.band.management_npr' ? oldManagement : oldFounder,
          version: 1,
          writable: true,
        }),
      );
      api.putSetting.mockResolvedValueOnce({ version: 2 }).mockRejectedValueOnce(
        new ApiError(409, 'stale', {
          error: {
            code: 'stale_setting',
            message: 'Reload to see current value.',
            correlationId: 'c1',
          },
        }),
      );
      const result = await saveBandsAction(
        IDLE,
        form({ management, founder, managementVersion: '1', founderVersion: '1' }),
      );
      expect(result.status).toBe('error');
      expect(api.putSetting).toHaveBeenCalledTimes(2);
      for (const [index, key] of keys.entries()) {
        expect(api.putSetting).toHaveBeenNthCalledWith(
          index + 1,
          session,
          key,
          key === 'expense.band.management_npr' ? management : founder,
          1,
        );
      }
    },
  );

  it('checks both saved versions before changing either band', async () => {
    api.getSetting.mockImplementation((_session: Session, key: string) =>
      Promise.resolve({
        key,
        value: key === 'expense.band.management_npr' ? '100000' : '1000000',
        version: key === 'expense.band.management_npr' ? 1 : 2,
        writable: true,
      }),
    );
    const result = await saveBandsAction(
      IDLE,
      form({
        management: '200000',
        founder: '300000',
        managementVersion: '1',
        founderVersion: '1',
      }),
    );
    expect(result).toMatchObject({ status: 'error', stale: true });
    expect(api.putSetting).not.toHaveBeenCalled();
  });
});
