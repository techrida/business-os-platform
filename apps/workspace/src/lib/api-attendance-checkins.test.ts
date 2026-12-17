import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from './session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));

const {
  acceptAttendanceConsent,
  attachCheckinPhoto,
  createCheckin,
  getAttendanceConsent,
  getAttendanceToday,
  withdrawAttendanceConsent,
} = await import('./api-attendance-checkins');

const session = { accessToken: 'session-token', orgKind: 'staff', roles: ['sales'] } as Session;
const id = '11111111-1111-4111-8111-111111111111';
const employeeId = '22222222-2222-4222-8222-222222222222';
const documentId = '33333333-3333-4333-8333-333333333333';
const consent = {
  enabled: true,
  consentVersion: 1,
  text: 'Check-in terms',
  textSha256: 'a'.repeat(64),
  accepted: true,
  acceptedAt: '2026-12-14T03:15:00.000Z',
};
const checkin = {
  id,
  employeeId,
  direction: 'in' as const,
  serverTime: '2026-12-14T03:15:00.000Z',
  workDate: '2026-12-14',
  workMode: 'office' as const,
  locationStatus: 'captured' as const,
  photoStatus: 'pending' as const,
  note: null,
  latitude: 27.7172,
  longitude: 85.324,
  accuracyM: 5,
  photoDocumentId: documentId,
};
const today = {
  workDate: '2026-12-14',
  state: 'checked_in' as const,
  lastCheckin: checkin,
  consent,
  policy: { photoRequired: true, locationRequired: true },
  collectsPhoto: true,
  collectsLocation: true,
};
const response = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => vi.clearAllMocks());

describe('attendance check-in API client', () => {
  it('calls the check-in routes with the right method, path, headers and body', async () => {
    api.apiFetch
      .mockResolvedValueOnce(response(consent))
      .mockResolvedValueOnce(response(consent))
      .mockResolvedValueOnce(response(consent))
      .mockResolvedValueOnce(response(checkin))
      .mockResolvedValueOnce(response(checkin))
      .mockResolvedValueOnce(response(today));

    await expect(getAttendanceConsent(session)).resolves.toEqual(consent);
    await expect(
      acceptAttendanceConsent(session, { consentVersion: 1, textSha256: 'a'.repeat(64) }),
    ).resolves.toEqual(consent);
    await expect(withdrawAttendanceConsent(session)).resolves.toEqual(consent);
    const body = {
      direction: 'in' as const,
      clientTime: '2026-12-14T03:15:00.000Z',
      workMode: 'office' as const,
      location: { status: 'captured' as const, latitude: 27.7172, longitude: 85.324, accuracyM: 5 },
      note: null,
    };
    await expect(createCheckin(session, body, 'key-1')).resolves.toEqual(checkin);
    await expect(attachCheckinPhoto(session, id, { documentId })).resolves.toEqual(checkin);
    await expect(getAttendanceToday(session)).resolves.toEqual(today);

    const calls = api.apiFetch.mock.calls as unknown as Array<
      [Session, string, RequestInit | undefined]
    >;
    expect(calls.map(([, path, init]) => [init?.method ?? 'GET', path])).toEqual([
      ['GET', '/v1/attendance/consent'],
      ['POST', '/v1/attendance/consent/accept'],
      ['POST', '/v1/attendance/consent/withdraw'],
      ['POST', '/v1/attendance/checkins'],
      ['POST', `/v1/attendance/checkins/${id}/photo`],
      ['GET', '/v1/attendance/today'],
    ]);
    const consentInit = calls[1]?.[2];
    expect(consentInit?.body).toBe(
      JSON.stringify({ consentVersion: 1, textSha256: 'a'.repeat(64) }),
    );
    expect(calls[2]?.[2]?.body).toBeUndefined();
    expect(calls[3]?.[2]?.headers).toMatchObject({ 'idempotency-key': 'key-1' });
    expect(calls[3]?.[2]?.body).toBe(JSON.stringify(body));
    expect(calls[4]?.[2]?.body).toBe(JSON.stringify({ documentId }));
  });
});
