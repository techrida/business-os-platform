import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const api = vi.hoisted(() => ({
  lockAttendancePeriod: vi.fn(),
  requestPeriodReopen: vi.fn(),
}));
vi.mock('@/lib/api-attendance-periods', () => api);

const { lockPeriodAction, requestReopenAction } = await import('./actions');

const ID = '00000000-0000-4000-8000-0000000000d1';
const refusal = (status: number, code: string, message: string) =>
  new ApiError(status, `failed with ${status}`, {
    error: { code, message, correlationId: 'c1' },
  });

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
});

describe('period actions', () => {
  it('PA2 period actions map API codes to plain sentences', async () => {
    api.lockAttendancePeriod.mockRejectedValueOnce(
      refusal(409, 'period_not_ended', 'The period has not ended.'),
    );
    expect(await lockPeriodAction({ id: ID, expectedVersion: 1 })).toEqual({
      ok: false,
      message: 'This period has not ended yet.',
    });

    api.lockAttendancePeriod.mockRejectedValueOnce(
      refusal(409, 'period_days_queued', 'Days are still queued.'),
    );
    expect(await lockPeriodAction({ id: ID, expectedVersion: 1 })).toEqual({
      ok: false,
      message: 'Some days are still being recalculated. Try again in 15 minutes.',
    });

    api.lockAttendancePeriod.mockRejectedValueOnce(
      refusal(409, 'period_locked', 'The period is locked.'),
    );
    expect(await lockPeriodAction({ id: ID, expectedVersion: 1 })).toEqual({
      ok: false,
      message: 'This period is already locked.',
    });

    const reopenInput = {
      id: ID,
      expectedVersion: 2,
      scope: 'period_and_register' as const,
      reason: 'Wrong import',
      key: 'k1',
    };

    api.requestPeriodReopen.mockRejectedValueOnce(
      refusal(409, 'period_not_locked', 'The period is open.'),
    );
    expect(await requestReopenAction(reopenInput)).toEqual({
      ok: false,
      message: 'This period is open. There is nothing to reopen.',
    });

    api.requestPeriodReopen.mockRejectedValueOnce(
      refusal(409, 'reopen_already_requested', 'A reopen request is already open.'),
    );
    expect(await requestReopenAction(reopenInput)).toEqual({
      ok: false,
      message: 'A request to reopen this period is already waiting.',
    });

    api.requestPeriodReopen.mockRejectedValueOnce(
      refusal(409, 'register_consumed', 'Payroll has already used this register.'),
    );
    expect(await requestReopenAction(reopenInput)).toEqual({
      ok: false,
      message: 'Payroll has already used this register.',
    });
  });
});
