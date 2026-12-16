import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api-error';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  recalculateAttendance: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api-attendance', () => ({
  recalculateAttendance: mocks.recalculateAttendance,
}));

const { recalculateAction } = await import('./actions');
const session = { accessToken: 'test', orgKind: 'staff', roles: ['founder'] } as Session;
const range = { from: '2026-12-01', to: '2026-12-02' };
const error = (code: string, message: string) =>
  new ApiError(400, message, {
    error: { code, message, correlationId: 'attendance-action-test' },
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
});

describe('Attendance recalculation action', () => {
  it('PA1 validates the range, reports API refusals and revalidates after a successful queue', async () => {
    await expect(recalculateAction({ from: 'bad', to: '2026-12-02' })).resolves.toEqual({
      ok: false,
      message: 'Choose a start and an end date.',
    });
    expect(mocks.recalculateAttendance).not.toHaveBeenCalled();

    mocks.recalculateAttendance.mockResolvedValue({ queued: 1 });
    await expect(recalculateAction(range)).resolves.toEqual({
      ok: true,
      queued: 1,
      message: 'Recalculation queued for 1 day.',
    });
    expect(mocks.requireStaffSession).toHaveBeenCalledWith('/attendance/admin');
    expect(mocks.recalculateAttendance).toHaveBeenCalledWith(session, range);
    expect(cache.revalidatePath).toHaveBeenCalledWith('/attendance/admin');

    cache.revalidatePath.mockClear();
    mocks.recalculateAttendance.mockRejectedValue(
      error('period_locked', 'This period is locked.'),
    );
    await expect(recalculateAction(range)).resolves.toEqual({
      ok: false,
      message: 'Part of this range is in a locked period. Ask to reopen the period first.',
    });

    mocks.recalculateAttendance.mockRejectedValue(
      error('bad_request', 'Choose a range of 62 days or fewer'),
    );
    await expect(recalculateAction(range)).resolves.toEqual({
      ok: false,
      message: 'Choose a range of 62 days or fewer',
    });

    mocks.recalculateAttendance.mockRejectedValue(new Error('unavailable'));
    await expect(recalculateAction(range)).resolves.toEqual({
      ok: false,
      message: 'Something went wrong. Try again.',
    });
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });
});
