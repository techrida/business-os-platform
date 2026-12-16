import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import * as attendance from './api-attendance';
import type { AttendanceDayDetailDto, AttendanceDayDto } from '@bos/contracts';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const id = '11111111-1111-4111-8111-111111111111';
const session = {} as Session;
const day: AttendanceDayDto = {
  id,
  employeeId: id,
  workDate: '2026-12-07',
  dayKind: 'workday',
  shiftId: null,
  firstIn: null,
  lastOut: null,
  workedMinutes: 0,
  lateMinutes: 0,
  earlyMinutes: 0,
  overtimeMinutes: 0,
  status: 'present',
  leaveRequestId: null,
  exceptionCodes: [],
  calcVersion: 1,
  computedAt: '2026-12-07T00:00:00.000Z',
  periodId: null,
  createdAt: '2026-12-07T00:00:00.000Z',
  updatedAt: '2026-12-07T00:00:00.000Z',
  employee: { id, employeeNo: 'E-001', displayName: 'Anita Break', userId: id },
  locked: false,
};
const detail: AttendanceDayDetailDto = { ...day, sources: [], checkins: [], corrections: [] };

beforeEach(() => vi.resetAllMocks());

describe('Attendance client', () => {
  it('F1 builds list queries, pages through the register, filters exceptions and queues recalculation', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(
      Response.json([day], { headers: { 'x-total-count': '42' } }),
    );
    await expect(
      attendance.listAttendanceDays(session, {
        from: 'a',
        to: 'b',
        view: 'team',
        status: ['absent', 'present'],
      }),
    ).resolves.toEqual({ items: [day], total: 42 });
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/attendance/days?from=a&to=b&view=team&status=absent&status=present',
      undefined,
    );

    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json([day]));
    await expect(attendance.listAttendanceDays(session, { from: 'a', to: 'b' })).resolves.toEqual({
      items: [day],
      total: 1,
    });

    const page500 = Array.from({ length: 500 }, () => day);
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(Response.json(page500, { headers: { 'x-total-count': '1200' } }))
      .mockResolvedValueOnce(Response.json(page500, { headers: { 'x-total-count': '1200' } }))
      .mockResolvedValueOnce(
        Response.json(
          Array.from({ length: 200 }, () => day),
          {
            headers: { 'x-total-count': '1200' },
          },
        ),
      );
    const complete = await attendance.listAllAttendanceDays(session, { from: 'a', to: 'b' });
    expect(complete).toEqual({
      items: Array.from({ length: 1200 }, () => day),
      total: 1200,
      truncated: false,
    });
    expect(
      vi
        .mocked(apiFetch)
        .mock.calls.slice(-3)
        .map(([, path]) => new URL(path, 'http://api').searchParams.get('offset')),
    ).toEqual(['0', '500', '1000']);

    vi.mocked(apiFetch)
      .mockClear()
      .mockImplementation(() =>
        Promise.resolve(Response.json(page500, { headers: { 'x-total-count': '6000' } })),
      );
    const capped = await attendance.listAllAttendanceDays(session, { from: 'a', to: 'b' });
    expect(capped).toEqual({
      items: Array.from({ length: 5000 }, () => day),
      total: 6000,
      truncated: true,
    });
    expect(apiFetch).toHaveBeenCalledTimes(attendance.ATTENDANCE_REGISTER_MAX_PAGES);

    vi.mocked(apiFetch).mockClear().mockResolvedValueOnce(Response.json([]));
    await expect(
      attendance.listAttendanceExceptions(session, {
        period: '2082-07',
        kind: ['photo_missing', 'late_beyond_grace'],
      }),
    ).resolves.toEqual([]);
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/attendance/exceptions?period=2082-07&kind=photo_missing&kind=late_beyond_grace',
      undefined,
    );

    const body = { from: 'a', to: 'b' };
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ queued: 2 }));
    await expect(attendance.recalculateAttendance(session, body)).resolves.toEqual({ queued: 2 });
    expect(apiFetch).toHaveBeenLastCalledWith(session, '/v1/attendance/recalculate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  });

  it('gets a day through H20’s existing date query route', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(detail));
    await expect(attendance.getAttendanceDay(session, id, '2026-12-07')).resolves.toEqual(detail);
    expect(apiFetch).toHaveBeenCalledWith(
      session,
      `/v1/attendance/days/${id}?date=2026-12-07`,
      undefined,
    );
  });
});
