import { beforeEach, describe, expect, it, vi } from 'vitest';

import { STALE_SETTING_MESSAGE } from '@/components/settings/stale-setting';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const admin = vi.hoisted(() => ({ putSetting: vi.fn() }));
vi.mock('@/lib/api-admin', () => admin);

const { saveRetentionAction } = await import('./actions');
const { IDLE } = await import('../../action-state');

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const BAD_MONTHS = 'Enter a whole number of months from 1 to 600, or leave it empty.';

beforeEach(() => {
  vi.resetAllMocks();
  guard.requireSection.mockResolvedValue(session);
  admin.putSetting.mockResolvedValue({ version: 1 });
});

describe('saveRetentionAction', () => {
  it('saves a period with the loaded version', async () => {
    const state = await saveRetentionAction(
      IDLE,
      form({ dataClass: 'raw_punches', months: '12', expectedVersion: '' }),
    );
    expect(guard.requireSection).toHaveBeenCalledWith('people.retention');
    expect(admin.putSetting).toHaveBeenCalledWith(
      session,
      'people.retention.raw_punches',
      12,
      null,
    );
    expect(state).toEqual({ status: 'ok', message: 'Retention period saved.' });
    expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/people/retention');

    await saveRetentionAction(
      IDLE,
      form({ dataClass: 'employee_file', months: '24', expectedVersion: '3' }),
    );
    expect(admin.putSetting).toHaveBeenLastCalledWith(
      session,
      'people.retention.employee_file',
      24,
      3,
    );
  });

  it('an empty field clears the period; a bad number is refused before any request', async () => {
    const cleared = await saveRetentionAction(
      IDLE,
      form({ dataClass: 'checkin_photo', months: '  ', expectedVersion: '2' }),
    );
    expect(admin.putSetting).toHaveBeenCalledWith(
      session,
      'people.retention.checkin_photo',
      null,
      2,
    );
    expect(cleared).toEqual({
      status: 'ok',
      message: 'Retention cleared. Nothing will be removed.',
    });

    admin.putSetting.mockClear();
    for (const months of ['0', '1.5', '601', 'twelve']) {
      const state = await saveRetentionAction(
        IDLE,
        form({ dataClass: 'checkin_photo', months, expectedVersion: '' }),
      );
      expect(state).toEqual({ status: 'error', message: BAD_MONTHS, fields: { months } });
    }
    const unknown = await saveRetentionAction(
      IDLE,
      form({ dataClass: 'salary', months: '6', expectedVersion: '' }),
    );
    expect(unknown).toEqual({ status: 'error', message: 'Unknown data class.' });
    const noField = new FormData();
    noField.set('dataClass', 'checkin_photo');
    noField.set('expectedVersion', '2');
    expect(await saveRetentionAction(IDLE, noField)).toEqual({
      status: 'error',
      message: BAD_MONTHS,
    });
    expect(admin.putSetting).not.toHaveBeenCalled();
  });

  it('a stale save says so and asks to reload', async () => {
    admin.putSetting.mockRejectedValue({
      status: 409,
      body: { error: { code: 'stale_setting', message: 'stale', correlationId: 'cid-1' } },
    });
    const state = await saveRetentionAction(
      IDLE,
      form({ dataClass: 'leave_evidence', months: '6', expectedVersion: '1' }),
    );
    expect(state).toEqual({ status: 'error', message: STALE_SETTING_MESSAGE, stale: true });
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });
});
