import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createShift,
  listShiftAssignments,
  listShifts,
  updateShift,
  updateShiftAssignment,
} from './api-attendance-shifts';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const session: Session = {
  id: 'A'.repeat(43),
  sub: '00000000-0000-4000-8000-0000000000a1',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['hr'],
  accessToken: 'eyJ.secret-access-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
  const requestInit = init ?? {};
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  const headers = new Headers(requestInit.headers);
  return {
    url: new URL(href),
    method: requestInit.method ?? 'GET',
    contentType: headers.get('content-type'),
    body:
      typeof requestInit.body === 'string' ? (JSON.parse(requestInit.body) as unknown) : undefined,
  };
}

const ID = '00000000-0000-4000-8000-0000000000c1';
const shift = {
  id: ID,
  name: 'A',
  startTime: '09:00',
  endTime: '17:00',
  crossesMidnight: false,
  breakMinutes: 30,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  overtimeAfterMinutes: null,
  status: 'active',
  createdBy: ID,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
};
const assignment = {
  id: ID,
  employeeId: null,
  shiftId: ID,
  weekdays: [1],
  effectiveFrom: '2026-12-07',
  effectiveTo: null,
  createdBy: ID,
  version: 1,
  createdAt: '2026-12-07T06:00:00.000Z',
  updatedAt: '2026-12-07T06:00:00.000Z',
  shiftName: 'A',
  employee: null,
};

beforeEach(() => {
  vi.stubEnv('API_INTERNAL_URL', 'http://api:3001');
  for (const [k, v] of Object.entries({
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'client-123',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'proj-42',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://valkey.test:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  })) {
    vi.stubEnv(k, v);
  }
  __resetEnvForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  __resetEnvForTests();
});

describe('shift routes client', () => {
  it('F1 calls the shift routes with the right method, path and body', async () => {
    fetchMock.mockResolvedValueOnce(json([shift]));
    await listShifts(session);
    expect(lastCall()).toMatchObject({ method: 'GET' });
    expect(lastCall().url.pathname).toBe('/v1/attendance/shifts');

    fetchMock.mockResolvedValueOnce(json(shift, 201));
    const body = {
      name: 'A',
      startTime: '09:00',
      endTime: '17:00',
      breakMinutes: 30,
      graceInMinutes: 10,
      graceOutMinutes: 10,
      fullDayMinutes: 450,
      halfDayMinutes: 225,
      overtimeAfterMinutes: null,
    };
    await createShift(session, body);
    expect(lastCall()).toMatchObject({ method: 'POST', body, contentType: 'application/json' });

    fetchMock.mockResolvedValueOnce(json(shift));
    const retire = { expectedVersion: 2, shift: { status: 'retired' as const } };
    await updateShift(session, 's1', retire);
    expect(lastCall()).toMatchObject({ method: 'PATCH', body: retire });
    expect(lastCall().url.pathname).toBe('/v1/attendance/shifts/s1');

    fetchMock.mockResolvedValueOnce(json([assignment]));
    await listShiftAssignments(session, { employeeId: 'e1' });
    expect(lastCall().url.pathname).toBe('/v1/attendance/shift-assignments');
    expect(lastCall().url.searchParams.get('employeeId')).toBe('e1');

    fetchMock.mockResolvedValueOnce(json(assignment));
    const edit = { expectedVersion: 1, assignment: { weekdays: [1, 2] } };
    await updateShiftAssignment(session, 'a1', edit);
    expect(lastCall()).toMatchObject({ method: 'PATCH', body: edit });
    expect(lastCall().url.pathname).toBe('/v1/attendance/shift-assignments/a1');
  });
});
