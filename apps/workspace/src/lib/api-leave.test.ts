import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './api';
import {
  addLeavePolicy,
  createLeaveAdjustment,
  getLeaveTeamCalendar,
  listLeaveBalances,
  runLeaveAccrual,
} from './api-leave';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const session: Session = {
  id: 'A'.repeat(43),
  sub: '00000000-0000-4000-8000-000000000001',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['founder'],
  accessToken: 'token-1',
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

function call(index: number): { url: URL; method: string; headers: Headers; body: unknown } {
  const [url, init] = fetchMock.mock.calls[index] ?? [];
  const requestInit = init ?? {};
  const href = url instanceof Request ? url.url : url instanceof URL ? url.href : (url ?? '');
  return {
    url: new URL(href),
    method: requestInit.method ?? 'GET',
    headers: new Headers(requestInit.headers),
    body:
      typeof requestInit.body === 'string' ? (JSON.parse(requestInit.body) as unknown) : undefined,
  };
}

const ID = '00000000-0000-4000-8000-0000000000aa';
const T1 = '00000000-0000-4000-8000-0000000000b1';
const Y1 = '00000000-0000-4000-8000-0000000000c1';
const E1 = '00000000-0000-4000-8000-0000000000d1';
const AT = '2026-12-01T00:00:00.000Z';

const leaveType = {
  id: T1,
  key: 'annual',
  name: 'Annual leave',
  paid: true,
  sensitive: false,
  status: 'draft',
  confirmedAt: null,
  confirmedBy: null,
  createdBy: null,
  version: 2,
  createdAt: AT,
  updatedAt: AT,
  confirmed: false,
  policies: [],
  policyInForce: null,
};
const entry = {
  id: ID,
  employeeId: E1,
  leaveTypeId: T1,
  leaveYearId: Y1,
  entryKind: 'opening',
  days: '5.00',
  effectiveDate: '2026-12-01',
  sourceType: 'manual',
  sourceId: ID,
  note: 'Carried from paper records',
  createdBy: null,
  createdAt: AT,
};
const run = {
  id: ID,
  periodStart: '2026-10-18',
  periodEnd: '2026-11-16',
  status: 'completed',
  employeesCount: 3,
  ranAt: AT,
  ranBy: null,
  createdAt: AT,
};
const policy = {
  effectiveFrom: '2026-01-01',
  accrualMethod: 'monthly' as const,
  accrualDays: '1.50',
  eligibility: {},
  allowHalfDay: true,
  allowNegative: false,
  countNonWorkingDays: false,
  payrollImpact: 'none' as const,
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

describe('leave client', () => {
  it('F1 calls the team calendar route with the month', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ month: '2083-08', from: '2026-11-15', to: '2026-12-14', days: [], rows: [] }),
    );

    const calendar = await getLeaveTeamCalendar(session, '2083-08');

    expect(calendar.month).toBe('2083-08');
    expect(call(0).method).toBe('GET');
    expect(`${call(0).url.pathname}${call(0).url.search}`).toBe(
      '/v1/leave/team-calendar?month=2083-08',
    );
  });

  it('calls the leave routes with the right method, path, key and body', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('[]', { status: 200, headers: { 'x-total-count': '0' } }))
      .mockResolvedValueOnce(json(leaveType, 201))
      .mockResolvedValueOnce(json(entry, 201))
      .mockResolvedValueOnce(json(run, 201));

    const page = await listLeaveBalances(session, { leaveYearId: 'y1' });
    await addLeavePolicy(session, 't1', { expectedVersion: 2, policy });
    const adjustment = {
      employeeId: E1,
      leaveTypeId: T1,
      leaveYearId: Y1,
      entryKind: 'opening' as const,
      days: '5',
      effectiveDate: '2026-12-01',
      note: 'Carried from paper records',
    };
    await createLeaveAdjustment(session, adjustment, 'key-1');
    await runLeaveAccrual(session, { periodStart: '2026-10-18', periodEnd: '2026-11-16' });

    expect(page).toEqual({ items: [], total: 0 });
    expect(call(0).method).toBe('GET');
    expect(`${call(0).url.pathname}${call(0).url.search}`).toBe(
      '/v1/leave/balances?leaveYearId=y1',
    );
    expect(call(1).method).toBe('POST');
    expect(call(1).url.pathname).toBe('/v1/leave/types/t1/policies');
    expect(call(1).body).toEqual({ expectedVersion: 2, policy });
    expect(call(2).method).toBe('POST');
    expect(call(2).url.pathname).toBe('/v1/leave/adjustments');
    expect(call(2).headers.get('idempotency-key')).toBe('key-1');
    expect(call(2).body).toEqual(adjustment);
    expect(call(3).method).toBe('POST');
    expect(call(3).url.pathname).toBe('/v1/leave/accrual-runs');
    expect(call(3).body).toEqual({ periodStart: '2026-10-18', periodEnd: '2026-11-16' });
  });

  it.each(['.', '..'])('rejects %s path segment with ApiError(404) without calling fetch', (id) => {
    let thrown: unknown;
    try {
      void addLeavePolicy(session, id, { expectedVersion: 1, policy });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ApiError);
    expect((thrown as ApiError).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
