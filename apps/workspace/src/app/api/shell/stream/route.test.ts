import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/lib/oidc', () => ({ refreshTokens: vi.fn() }));

// Only the cookie lookup is replaced; the real API client opens the stream through a stubbed fetch.
const getSession = vi.fn<(options?: { slide?: boolean }) => Promise<Session | null>>();
vi.mock('@/lib/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/session')>()),
  getSession: (options?: { slide?: boolean }) => getSession(options),
}));

const { GET } = await import('./route');

const STAFF: Session = {
  id: 'A'.repeat(43),
  sub: 'approver',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['finance'],
  accessToken: 'token',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};

const UPSTREAM = 'event: ping\ndata: {}\n\n';

const fetchMock = vi.fn<(input: URL, init?: RequestInit) => Promise<Response>>();

const request = () => new Request('https://app.test/api/shell/stream');

beforeEach(() => {
  for (const [k, v] of Object.entries({
    API_INTERNAL_URL: 'http://api:3001',
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'c',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
    OIDC_AUDIENCE: 'p',
    WORKSPACE_PUBLIC_URL: 'https://app.test',
    VALKEY_URL: 'redis://v:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  })) {
    vi.stubEnv(k, v);
  }
  __resetEnvForTests();
  getSession.mockReset();
  getSession.mockResolvedValue(STAFF);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('GET /api/shell/stream', () => {
  it('reads the session without sliding it and passes the stream through', async () => {
    fetchMock.mockResolvedValue(
      new Response(UPSTREAM, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );

    const res = await GET(request());

    expect(getSession).toHaveBeenCalledWith({ slide: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url?.pathname).toBe('/v1/notifications/stream');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(res.headers.get('cache-control')).toContain('no-transform');
    expect(await res.text()).toBe(UPSTREAM);
  });

  it('answers 401 with no session, 401 when the API refuses the token, 502 when the API is down', async () => {
    getSession.mockResolvedValueOnce(null);
    const noSession = await GET(request());
    expect(noSession.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Refused' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const refused = await GET(request());
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: { message: 'Sign in to continue.' } });

    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const down = await GET(request());
    expect(down.status).toBe(502);
    expect(await down.json()).toEqual({ error: { message: 'Live updates are unavailable.' } });
  });
});
