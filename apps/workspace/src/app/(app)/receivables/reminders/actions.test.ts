import { DEFAULT_REMINDER_RULES } from '@bos/contracts';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { STALE_SETTING_MESSAGE } from '@/components/settings/stale-setting';
import { saveReminderRulesAction } from './actions';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ putSetting: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({ accessToken: 't' }) }));
vi.mock('@/lib/api-admin', () => ({ putSetting: mocks.putSetting }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
const form = (rules: unknown = DEFAULT_REMINDER_RULES) => {
  const f = new FormData();
  f.set('rules', JSON.stringify(rules));
  f.set('version', '3');
  return f;
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.putSetting.mockResolvedValue({ version: 4 });
});
it('saves the rules and handles stale and refused', async () => {
  expect(await saveReminderRulesAction({}, form())).toEqual({ done: true, message: 'Saved.' });
  expect(mocks.putSetting).toHaveBeenCalledWith(
    { accessToken: 't' },
    'receivables.reminders',
    DEFAULT_REMINDER_RULES,
    3,
  );
  mocks.putSetting.mockRejectedValueOnce(
    Object.assign(new Error('stale'), {
      status: 409,
      body: { error: { code: 'stale_setting', message: 'Changed.', correlationId: 'c' } },
    }),
  );
  expect(await saveReminderRulesAction({}, form())).toEqual({
    error: STALE_SETTING_MESSAGE,
    reload: true,
  });
  mocks.putSetting.mockRejectedValueOnce(new ApiError(403, 'Forbidden'));
  expect(await saveReminderRulesAction({}, form())).toEqual({
    error: 'Your roles do not let you change reminder rules.',
  });
  mocks.putSetting.mockClear();
  expect(
    await saveReminderRulesAction(
      {},
      form({
        ...DEFAULT_REMINDER_RULES,
        steps: [
          { offsetDays: 7, createTask: true },
          { offsetDays: 7, createTask: false },
        ],
      }),
    ),
  ).toEqual({
    error: 'Check the steps: each needs a whole number of days from -60 to 365, and its own day.',
  });
  expect(mocks.putSetting).not.toHaveBeenCalled();
});
