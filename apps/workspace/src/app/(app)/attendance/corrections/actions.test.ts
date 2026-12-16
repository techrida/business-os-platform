import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['employee'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const api = vi.hoisted(() => ({
  createAttendanceCorrection: vi.fn(),
  updateAttendanceCorrection: vi.fn(),
  submitAttendanceCorrection: vi.fn(),
  cancelAttendanceCorrection: vi.fn(),
}));
vi.mock('@/lib/api-attendance-periods', () => api);

const { saveCorrectionDraftAction, submitCorrectionAction, cancelCorrectionAction } =
  await import('./actions');

const ID = '00000000-0000-4000-8000-0000000000c1';
const input = {
  workDate: '2026-11-02',
  kind: 'missed_punch' as const,
  requestedIn: '2026-11-02T03:30:00.000Z',
  requestedOut: null,
  reason: 'Forgot to punch in',
};
const refusal = (status: number, code: string, message: string) =>
  new ApiError(status, `failed with ${status}`, {
    error: { code, message, correlationId: 'c1' },
  });

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
});

describe('correction actions', () => {
  it('PA1 correction actions map API codes to plain sentences', async () => {
    api.createAttendanceCorrection.mockRejectedValueOnce(
      refusal(409, 'no_employee_record', 'You have no employee record.'),
    );
    expect(
      await saveCorrectionDraftAction({ id: null, expectedVersion: null, correction: input }),
    ).toEqual({
      ok: false,
      message: 'You need an employee record to request a correction. Ask HR.',
    });

    api.updateAttendanceCorrection.mockRejectedValueOnce(
      refusal(409, 'correction_not_editable', 'This correction can no longer be changed.'),
    );
    expect(
      await saveCorrectionDraftAction({ id: ID, expectedVersion: 1, correction: input }),
    ).toEqual({
      ok: false,
      message: 'This correction can no longer be changed.',
    });

    api.createAttendanceCorrection.mockRejectedValueOnce(
      refusal(400, 'bad_request', 'Give the check-in time, the check-out time or both.'),
    );
    expect(
      await saveCorrectionDraftAction({ id: null, expectedVersion: null, correction: input }),
    ).toEqual({
      ok: false,
      message: 'Give the check-in time, the check-out time or both.',
    });

    api.submitAttendanceCorrection.mockRejectedValueOnce(
      refusal(422, 'NO_ELIGIBLE_APPROVER', 'No approver is eligible.'),
    );
    expect(await submitCorrectionAction({ id: ID, expectedVersion: 1, key: 'k1' })).toEqual({
      ok: false,
      message: 'Nobody can approve this correction yet. Ask an administrator.',
    });

    api.submitAttendanceCorrection.mockRejectedValueOnce(
      refusal(409, 'correction_not_editable', 'This correction can no longer be changed.'),
    );
    expect(await submitCorrectionAction({ id: ID, expectedVersion: 1, key: 'k1' })).toEqual({
      ok: false,
      message: 'This correction can no longer be changed.',
    });

    api.submitAttendanceCorrection.mockRejectedValueOnce(
      refusal(400, 'bad_request', 'Give the check-in time, the check-out time or both.'),
    );
    expect(await submitCorrectionAction({ id: ID, expectedVersion: 1, key: 'k1' })).toEqual({
      ok: false,
      message: 'Give the check-in time, the check-out time or both.',
    });

    api.cancelAttendanceCorrection.mockRejectedValueOnce(
      refusal(409, 'correction_status_invalid', 'This correction cannot be cancelled now.'),
    );
    expect(await cancelCorrectionAction({ id: ID, expectedVersion: 2 })).toEqual({
      ok: false,
      message: 'This correction cannot be cancelled now.',
    });
  });
});
