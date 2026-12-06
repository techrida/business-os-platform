import { bsToAd } from '@bos/locale';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  putWeekendRule: vi.fn(),
  createHoliday: vi.fn(),
  deleteHoliday: vi.fn(),
  publishHolidayYear: vi.fn(),
}));
vi.mock('@/lib/api-work-calendar', () => api);

const {
  createHolidayAction,
  deleteHolidayAction,
  publishHolidayYearAction,
  saveWeekendRuleAction,
} = await import('./actions');
const { DATE_NOT_IN_MONTH, HOLIDAY_EXISTS } = await import('./copy');
const { IDLE } = await import('../../action-state');

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const errorBody = (code: string, message: string) => ({
  error: { code, message, correlationId: 'c1' },
});
const holidayForm = (over: Record<string, string> = {}) =>
  form({
    bsYear: '2083',
    bsMonth: '8',
    bsDay: '22',
    name: 'Test Holiday',
    kind: 'public',
    audience: 'all',
    idempotencyKey: KEY,
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('calendar actions', () => {
  it('saving the weekend reads the radios and posts one rule', async () => {
    api.putWeekendRule.mockResolvedValue([]);
    const state = await saveWeekendRuleAction(
      IDLE,
      form({
        day1: 'work',
        day2: 'work',
        day3: 'work',
        day4: 'work',
        day5: 'half',
        day6: 'weekend',
        day7: 'work',
        effectiveFrom: '2026-12-01',
      }),
    );
    expect(guard.requireSection).toHaveBeenCalledWith('people.calendar');
    expect(api.putWeekendRule).toHaveBeenCalledWith(session, {
      effectiveFrom: '2026-12-01',
      weekendDays: [6],
      halfDays: [5],
    });
    expect(state.status).toBe('ok');
    expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/people/calendar');
  });

  it('a holiday is posted in AD from the BS date picked', async () => {
    api.createHoliday.mockResolvedValue({});
    const state = await createHolidayAction(IDLE, holidayForm());
    expect(state.status).toBe('ok');
    expect(api.createHoliday).toHaveBeenCalledWith(
      session,
      {
        holidayDate: bsToAd({ year: 2083, month: 8, day: 22 }),
        name: 'Test Holiday',
        nameNp: null,
        kind: 'public',
        audience: 'all',
        halfDay: false,
      },
      KEY,
    );
  });

  it('a day not in the month and a duplicate holiday are shown under the day', async () => {
    const outside = await createHolidayAction(IDLE, holidayForm({ bsDay: '33' }));
    expect(outside.fieldErrors?.bsDay).toBe(DATE_NOT_IN_MONTH);
    expect(api.createHoliday).not.toHaveBeenCalled();

    api.createHoliday.mockRejectedValue(
      new ApiError(
        409,
        'POST /v1/work-calendar/holidays failed with 409',
        errorBody('holiday_exists', 'exists'),
      ),
    );
    const duplicate = await createHolidayAction(IDLE, holidayForm());
    expect(duplicate.fieldErrors?.bsDay).toBe(HOLIDAY_EXISTS);
  });

  it('publish and delete call the API and refresh the page', async () => {
    api.publishHolidayYear.mockResolvedValue({});
    api.deleteHoliday.mockResolvedValue(undefined);
    expect((await publishHolidayYearAction(2083)).status).toBe('ok');
    expect((await deleteHolidayAction(ID, 2)).status).toBe('ok');
    expect(api.publishHolidayYear).toHaveBeenCalledWith(session, 2083);
    expect(api.deleteHoliday).toHaveBeenCalledWith(session, ID, 2);
    expect(cache.revalidatePath).toHaveBeenCalledTimes(2);
    api.publishHolidayYear.mockClear();
    expect((await publishHolidayYearAction(1999)).status).toBe('error');
    expect(api.publishHolidayYear).not.toHaveBeenCalled();
  });
});
