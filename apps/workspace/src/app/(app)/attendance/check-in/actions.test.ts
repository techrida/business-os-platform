import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const auth = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => auth);
const api = vi.hoisted(() => ({
  createCheckin: vi.fn(),
  acceptAttendanceConsent: vi.fn(),
  withdrawAttendanceConsent: vi.fn(),
}));
vi.mock('@/lib/api-attendance-checkins', () => api);

const { checkInAction } = await import('./actions');

const session = { accessToken: 't', orgKind: 'staff', roles: ['sales'] } as Session;
const id = '11111111-1111-4111-8111-111111111111';
const key = '22222222-2222-4222-8222-222222222222';
const body = {
  direction: 'in' as const,
  clientTime: '2026-12-14T03:15:00.000Z',
  workMode: 'office' as const,
  location: { status: 'not_collected' as const },
};
const checkin = {
  id,
  employeeId: '33333333-3333-4333-8333-333333333333',
  direction: 'in' as const,
  serverTime: '2026-12-14T03:15:00.000Z',
  workDate: '2026-12-14',
  workMode: 'office' as const,
  locationStatus: 'not_collected' as const,
  photoStatus: 'not_collected' as const,
  note: null,
};
const errorBody = (code: string, message: string) => ({
  error: { code, message, correlationId: 'test-correlation' },
});

beforeEach(() => {
  vi.clearAllMocks();
  auth.requireStaffSession.mockResolvedValue(session);
});

describe('check-in actions', () => {
  it('PA1 checkInAction sends the key and maps refusals', async () => {
    api.createCheckin.mockResolvedValueOnce(checkin);
    await expect(checkInAction(body, key)).resolves.toEqual({ status: 'ok', checkin });
    expect(auth.requireStaffSession).toHaveBeenCalledWith('/attendance/check-in');
    expect(api.createCheckin).toHaveBeenCalledWith(session, body, key);
    expect(cache.revalidatePath).toHaveBeenCalledWith('/attendance/check-in');
    expect(cache.revalidatePath).toHaveBeenCalledWith('/');

    api.createCheckin.mockRejectedValueOnce(
      new ApiError(
        409,
        'already checked in',
        errorBody('already_checked_in', 'You are already checked in.'),
      ),
    );
    await expect(checkInAction(body, key)).resolves.toEqual({
      status: 'error',
      message: 'You are already checked in.',
      retry: false,
    });

    api.createCheckin.mockRejectedValueOnce(new TypeError('offline'));
    await expect(checkInAction(body, key)).resolves.toEqual({
      status: 'error',
      message: 'Not recorded. Try again, or request a correction.',
      retry: true,
    });

    api.createCheckin.mockClear();
    await expect(checkInAction(body, 'x')).resolves.toMatchObject({
      status: 'error',
      retry: false,
    });
    expect(api.createCheckin).not.toHaveBeenCalled();
  });
});
