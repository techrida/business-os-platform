import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/lib/oidc', () => ({ refreshTokens: vi.fn() }));

// Only the cookie lookup is replaced; the real API client sends the warm-up through a stubbed fetch.
const getSession = vi.fn<(options?: { slide?: boolean }) => Promise<Session | null>>();
vi.mock('@/lib/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/session')>()),
  getSession: (options?: { slide?: boolean }) => getSession(options),
}));

const { POST } = await import('./route');

const STAFF: Session = {
  id: 'A'.repeat(43),
  sub: 'uploader',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['sales'],
  accessToken: 'token',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};

const fetchMock = vi.fn<(input: URL, init?: RequestInit) => Promise<Response>>();

const warmRequest = (origin: string) =>
  new Request('https://app.test/api/documents/scanner/warm', {
    method: 'POST',
    headers: { origin },
  });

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
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/documents/scanner/warm', () => {
  it('warms without sliding the session; refuses another origin; 204 even when the API fails', async () => {
    const warmed = await POST(warmRequest('https://app.test'));
    expect(warmed.status).toBe(204);
    expect(getSession).toHaveBeenCalledWith({ slide: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toMatch(/\/v1\/documents\/scanner\/warm$/);
    expect(init?.method).toBe('POST');

    fetchMock.mockClear();
    const foreign = await POST(warmRequest('https://evil.test'));
    expect(foreign.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockRejectedValue(new Error('api down'));
    expect((await POST(warmRequest('https://app.test'))).status).toBe(204);
  });
});
