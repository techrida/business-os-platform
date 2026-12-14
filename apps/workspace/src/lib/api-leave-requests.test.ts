import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askToCancelLeaveRequest,
  cancelLeaveRequest,
  createLeaveRequest,
  decideLeaveCancel,
  getLeaveOverview,
  getLeaveRequest,
  listLeaveRequests,
  markLeaveEvidenceSeen,
  previewLeaveRequest,
  submitLeaveRequest,
  updateLeaveRequest,
} from './api-leave';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
const session: Session = {
  id: 'A'.repeat(43),
  sub: '00000000-0000-4000-8000-0000000000a1',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['founder'],
  accessToken: 'token',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};
const fetchMock = vi.fn<typeof fetch>();
const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  });
beforeEach(() => {
  vi.stubEnv('API_INTERNAL_URL', 'http://api:3001');
  for (const [key, value] of Object.entries({
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'client',
    OIDC_CLIENT_SECRET: 'secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'test',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://valkey.test:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 1).toString('base64'),
  }))
    vi.stubEnv(key, value);
  __resetEnvForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  __resetEnvForTests();
});

describe('leave request client', () => {
  it('F1 uses each request endpoint, method, and idempotency key', async () => {
    const id = '00000000-0000-4000-8000-0000000000b2';
    const body = {
      leaveTypeId: id,
      startDate: '2026-12-14',
      endDate: '2026-12-15',
      startPart: 'full' as const,
      endPart: 'full' as const,
    };
    const calls: {
      invoke: () => Promise<unknown>;
      path: string;
      method: string;
      key?: string;
      list?: boolean;
    }[] = [
      {
        invoke: () => previewLeaveRequest(session, body),
        path: '/v1/leave/requests/preview',
        method: 'POST',
      },
      {
        invoke: () => createLeaveRequest(session, body),
        path: '/v1/leave/requests',
        method: 'POST',
      },
      {
        invoke: () => updateLeaveRequest(session, id, { expectedVersion: 1, request: body }),
        path: `/v1/leave/requests/${id}`,
        method: 'PATCH',
      },
      {
        invoke: () => submitLeaveRequest(session, id, { expectedVersion: 1 }, 'key-submit'),
        path: `/v1/leave/requests/${id}/submit`,
        method: 'POST',
        key: 'key-submit',
      },
      {
        invoke: () => cancelLeaveRequest(session, id, { expectedVersion: 1 }),
        path: `/v1/leave/requests/${id}/cancel`,
        method: 'POST',
      },
      {
        invoke: () =>
          askToCancelLeaveRequest(session, id, { expectedVersion: 1, reason: 'back early' }),
        path: `/v1/leave/requests/${id}/cancel-request`,
        method: 'POST',
      },
      {
        invoke: () => decideLeaveCancel(session, id, { expectedVersion: 1, decision: 'accept' }),
        path: `/v1/leave/requests/${id}/cancel-request/decide`,
        method: 'POST',
      },
      {
        invoke: () => markLeaveEvidenceSeen(session, id, { expectedVersion: 1 }),
        path: `/v1/leave/requests/${id}/evidence-seen`,
        method: 'POST',
      },
      {
        invoke: () => listLeaveRequests(session, { view: 'mine' }),
        path: '/v1/leave/requests',
        method: 'GET',
        list: true,
      },
      {
        invoke: () => getLeaveRequest(session, id),
        path: `/v1/leave/requests/${id}`,
        method: 'GET',
      },
      { invoke: () => getLeaveOverview(session), path: '/v1/leave/overview', method: 'GET' },
    ];
    for (const call of calls) {
      fetchMock.mockResolvedValueOnce(call.list ? json([], { 'x-total-count': '0' }) : json({}));
      if (call.list) await expect(call.invoke()).resolves.toMatchObject({ items: [], total: 0 });
      else await expect(call.invoke()).rejects.toThrow();
      const [url, init] = fetchMock.mock.calls.at(-1)!;
      const href = url instanceof Request ? url.url : String(url);
      const request = url instanceof Request ? url : new Request(href, init);
      expect(new URL(href).pathname).toBe(call.path);
      expect(request.method).toBe(call.method);
      if (call.key) expect(request.headers.get('idempotency-key')).toBe(call.key);
    }
  });

  it('repeats status filters and reads the total count', async () => {
    fetchMock.mockResolvedValueOnce(json([], { 'x-total-count': '0' }));
    const result = await listLeaveRequests(session, {
      view: 'all',
      status: ['submitted', 'approved'],
      limit: 20,
    });
    expect(result).toEqual({ items: [], total: 0 });
    const [url] = fetchMock.mock.calls[0] ?? [];
    const href = url instanceof Request ? url.url : String(url);
    const parsed = new URL(href);
    expect(parsed.pathname).toBe('/v1/leave/requests');
    expect(parsed.searchParams.getAll('status')).toEqual(['submitted', 'approved']);
  });

  it('sends the submit idempotency key', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await expect(
      submitLeaveRequest(
        session,
        '00000000-0000-4000-8000-0000000000b2',
        { expectedVersion: 1 },
        'key-1',
      ),
    ).rejects.toThrow();
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('idempotency-key')).toBe('key-1');
  });
});
