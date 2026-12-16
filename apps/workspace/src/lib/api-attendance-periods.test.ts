import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cancelAttendanceCorrection,
  createAttendanceCorrection,
  ensureAttendancePeriods,
  getAttendanceCorrection,
  listAttendanceCorrections,
  listAttendancePeriods,
  lockAttendancePeriod,
  requestPeriodReopen,
  submitAttendanceCorrection,
  updateAttendanceCorrection,
} from './api-attendance-periods';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const TOKEN = 'eyJ.secret-access-token.sig';
const USER_A = '00000000-0000-4000-8000-0000000000a1';
const ID = '00000000-0000-4000-8000-0000000000d1';
const ORG_ID = '00000000-0000-4000-8000-000000000002';

const session: Session = {
  id: 'A'.repeat(43),
  sub: USER_A,
  orgId: ORG_ID,
  orgKind: 'staff',
  roles: ['founder'],
  accessToken: TOKEN,
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const correction = {
  id: ID,
  number: 'ATC-2083/84-00001',
  employeeId: ID,
  workDate: '2026-11-02',
  kind: 'missed_punch',
  requestedIn: '2026-11-02T03:30:00.000Z',
  requestedOut: null,
  reason: 'Forgot to punch in',
  status: 'draft',
  approvalRequestId: null,
  lockedPeriod: false,
  appliedAt: null,
  filedBy: USER_A,
  submittedAt: null,
  decidedAt: null,
  version: 1,
  createdAt: '2026-11-02T04:00:00.000Z',
  updatedAt: '2026-11-02T04:00:00.000Z',
  employee: { id: ID, employeeNo: 'E-001', displayName: 'Anita Break', userId: USER_A },
  evidenceDocumentIds: [],
};

const period = {
  id: ID,
  periodStart: '2026-11-17',
  periodEnd: '2026-12-16',
  bsYear: 2083,
  bsMonth: 8,
  status: 'open',
  lockCount: 0,
  lockedBy: null,
  lockedAt: null,
  reopenRequestId: null,
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  label: 'Mangsir 2083',
  queuedDays: 0,
  registerStatus: null,
  lockedByName: null,
};

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function lastCall(): { url: URL; method: string; body: unknown; key: string | null } {
  const [url, init] = fetchMock.mock.calls.at(-1) ?? [];
  const requestInit = init ?? {};
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  const headers = new Headers(requestInit.headers);
  return {
    url: new URL(href),
    method: requestInit.method ?? 'GET',
    body:
      typeof requestInit.body === 'string' ? (JSON.parse(requestInit.body) as unknown) : undefined,
    key: headers.get('idempotency-key'),
  };
}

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

describe('attendance correction and period client', () => {
  it('F1 each client call uses its path, method and key', async () => {
    const input = {
      workDate: '2026-11-02',
      kind: 'missed_punch' as const,
      requestedIn: '2026-11-02T03:30:00.000Z',
      reason: 'Forgot to punch in',
    };

    fetchMock.mockResolvedValueOnce(json(correction, 201));
    await createAttendanceCorrection(session, input);
    expect(lastCall()).toMatchObject({
      method: 'POST',
      body: input,
      key: null,
    });
    expect(lastCall().url.pathname).toBe('/v1/attendance/corrections');

    fetchMock.mockResolvedValueOnce(json({ ...correction, version: 2 }));
    await updateAttendanceCorrection(session, ID, {
      expectedVersion: 1,
      correction: input,
    });
    expect(lastCall()).toMatchObject({
      method: 'PATCH',
      body: { expectedVersion: 1, correction: input },
    });
    expect(lastCall().url.pathname).toBe(`/v1/attendance/corrections/${ID}`);

    fetchMock.mockResolvedValueOnce(json({ ...correction, status: 'submitted' }));
    await submitAttendanceCorrection(session, ID, { expectedVersion: 2 }, 'key-submit');
    expect(lastCall()).toMatchObject({ method: 'POST', key: 'key-submit' });
    expect(lastCall().url.pathname).toBe(`/v1/attendance/corrections/${ID}/submit`);

    fetchMock.mockResolvedValueOnce(json({ ...correction, status: 'cancelled' }));
    await cancelAttendanceCorrection(session, ID, { expectedVersion: 2 });
    expect(lastCall()).toMatchObject({ method: 'POST', body: { expectedVersion: 2 } });
    expect(lastCall().url.pathname).toBe(`/v1/attendance/corrections/${ID}/cancel`);

    fetchMock.mockResolvedValueOnce(json([correction], 200, { 'x-total-count': '1' }));
    const listed = await listAttendanceCorrections(session, {
      view: 'all',
      status: ['draft', 'approved'],
    });
    expect(listed).toEqual({ items: [correction], total: 1 });
    expect(lastCall().url.searchParams.getAll('status')).toEqual(['draft', 'approved']);
    expect(lastCall().url.pathname).toBe('/v1/attendance/corrections');

    fetchMock.mockResolvedValueOnce(json(correction));
    await getAttendanceCorrection(session, ID);
    expect(lastCall().method).toBe('GET');
    expect(lastCall().url.pathname).toBe(`/v1/attendance/corrections/${ID}`);

    fetchMock.mockResolvedValueOnce(json([period]));
    await listAttendancePeriods(session, { bsYear: 2082 });
    expect(lastCall().method).toBe('GET');
    expect(lastCall().url.pathname).toBe('/v1/attendance/periods');
    expect(lastCall().url.searchParams.get('bsYear')).toBe('2082');

    fetchMock.mockResolvedValueOnce(json([period]));
    await ensureAttendancePeriods(session, { bsYear: 2082 });
    expect(lastCall()).toMatchObject({ method: 'POST', body: { bsYear: 2082 } });
    expect(lastCall().url.pathname).toBe('/v1/attendance/periods/ensure');

    fetchMock.mockResolvedValueOnce(json({ ...period, status: 'locked' }));
    await lockAttendancePeriod(session, ID, { expectedVersion: 1 });
    expect(lastCall()).toMatchObject({ method: 'POST', body: { expectedVersion: 1 } });
    expect(lastCall().url.pathname).toBe(`/v1/attendance/periods/${ID}/lock`);

    const reopenBody = {
      expectedVersion: 2,
      scope: 'period_and_register' as const,
      reason: 'Wrong import',
    };
    fetchMock.mockResolvedValueOnce(json(period));
    await requestPeriodReopen(session, ID, reopenBody, 'key-reopen');
    expect(lastCall()).toMatchObject({ method: 'POST', key: 'key-reopen', body: reopenBody });
    expect(lastCall().url.pathname).toBe(`/v1/attendance/periods/${ID}/reopen-request`);
  });
});
