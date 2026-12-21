import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from '@/lib/api';
import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

import * as sessions from './route';
import * as revoke from './[ref]/revoke/route';

const seen = vi.hoisted(() => ({
  getSession: vi.fn<() => Promise<Session>>(),
  peekSession: vi.fn<(id: string) => Promise<{ idToken?: string } | null>>(),
  sessionTimes:
    vi.fn<
      (refs: readonly string[]) => Promise<Map<string, { createdAt: number; lastSeenAt: number }>>
    >(),
  sessionRef: vi.fn<(id: string) => string>(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: vi.fn(),
}));
vi.mock('@/lib/session', () => ({
  getSession: () => seen.getSession(),
  peekSession: (id: string) => seen.peekSession(id),
  sessionTimes: (refs: readonly string[]) => seen.sessionTimes(refs),
  sessionRef: (id: string) => seen.sessionRef(id),
}));

const fetchMock = vi.mocked(apiFetch);
const SESSION_REF = 'a'.repeat(64);
const REF = 'b'.repeat(64);
const ID_TOKEN = 'eyJ.id-token.sig';
const session = { id: 'S'.repeat(43), orgKind: 'customer', accessToken: 'test-token' } as Session;
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  for (const [key, value] of Object.entries({
    API_INTERNAL_URL: 'http://api:3001',
    OIDC_ISSUER: 'https://auth.test',
    OIDC_CLIENT_ID: 'c',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_REDIRECT_URI: 'https://portal.test/auth/callback',
    OIDC_AUDIENCE: 'p',
    PORTAL_PUBLIC_URL: 'https://portal.test',
    VALKEY_URL: 'redis://v:6379',
    SESSION_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
  }))
    vi.stubEnv(key, value);
  __resetEnvForTests();
  seen.getSession.mockReset().mockResolvedValue(session);
  seen.peekSession.mockReset().mockResolvedValue({ idToken: ID_TOKEN });
  seen.sessionRef.mockReset().mockReturnValue(SESSION_REF);
  seen.sessionTimes
    .mockReset()
    .mockResolvedValue(new Map([[REF, { createdAt: 1_700_000_000, lastSeenAt: 1_700_000_120 }]]));
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  __resetEnvForTests();
});

describe('portal sessions route wiring', () => {
  it('overlays portal session times and forwards the current session ref', async () => {
    fetchMock.mockResolvedValueOnce(
      reply([
        {
          ref: REF,
          app: 'portal',
          browser: 'Chrome 131',
          system: 'Windows',
          ip: '203.0.113.9',
          startedAt: null,
          lastSeenAt: null,
          current: true,
        },
      ]),
    );
    const response = await sessions.GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject([
      { startedAt: '2023-11-14T22:13:20.000Z', lastSeenAt: '2023-11-14T22:15:20.000Z' },
    ]);
    expect(seen.sessionTimes).toHaveBeenCalledWith([REF]);
  });

  it('refuses cross-site origin against PORTAL_PUBLIC_URL and forwards idToken/sessionRef on same-origin revoke', async () => {
    const crossSite = await revoke.POST(
      new Request('https://portal.test/api/me/sessions/revoke', {
        method: 'POST',
        headers: { origin: 'https://evil.test' },
      }),
      { params: Promise.resolve({ ref: REF }) },
    );
    expect(crossSite.status).toBe(403);
    expect(seen.getSession).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const ok = await revoke.POST(
      new Request('https://portal.test/api/me/sessions/revoke', {
        method: 'POST',
        headers: { origin: 'https://portal.test' },
      }),
      { params: Promise.resolve({ ref: REF }) },
    );
    expect(ok.status).toBe(204);
    const [, path, init] = fetchMock.mock.calls[0] ?? [];
    const headers = new Headers(init?.headers);
    expect(path).toBe(`/v1/me/sessions/${REF}/revoke`);
    expect(headers.get('x-bos-id-token')).toBe(ID_TOKEN);
    expect(headers.get('x-session-ref')).toBe(SESSION_REF);
  });
});
