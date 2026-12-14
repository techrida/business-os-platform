import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from '@/lib/api';
import { __resetEnvForTests } from '@/lib/env';
import type { Session } from '@/lib/session';

import * as sessions from './route';
import * as revoke from './[ref]/revoke/route';
import * as others from './revoke-others/route';
import * as signIns from '../sign-ins/route';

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
const dto = [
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
  {
    ref: 'c'.repeat(64),
    app: 'workspace',
    browser: 'Firefox 133',
    system: 'Linux',
    ip: null,
    startedAt: null,
    lastSeenAt: null,
    current: false,
  },
];
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const request = (url: string, origin = 'https://portal.test') =>
  new Request(url, { method: 'POST', headers: { origin } });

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

function sent(index = 0) {
  const [, path, init] = fetchMock.mock.calls[index] ?? [];
  const headers = new Headers(init?.headers);
  return { path, method: init?.method ?? 'GET', headers };
}

describe('sessions routes', () => {
  it('sends the current ref, fills this app times and leaves the other app times alone', async () => {
    fetchMock.mockResolvedValueOnce(reply(dto));
    const response = await sessions.GET();
    const body = (await response.json()) as typeof dto;
    expect(response.status).toBe(200);
    expect(sent()).toMatchObject({ path: '/v1/me/sessions', method: 'GET' });
    expect(sent().headers.get('x-session-ref')).toBe(SESSION_REF);
    expect(body[0]).toMatchObject({
      startedAt: '2023-11-14T22:13:20.000Z',
      lastSeenAt: '2023-11-14T22:15:20.000Z',
    });
    expect(body[1]).toMatchObject({ startedAt: null, lastSeenAt: null });
    expect(seen.sessionTimes).toHaveBeenCalledWith([REF]);
  });

  it('forwards the ID token and current ref and preserves a fresh-sign-in refusal', async () => {
    fetchMock.mockResolvedValueOnce(
      reply(
        {
          error: { code: 'step_up_required', message: 'again', correlationId: 'request-1' },
        },
        401,
      ),
    );
    const response = await revoke.POST(request('https://portal.test/api/me/sessions/revoke'), {
      params: Promise.resolve({ ref: REF }),
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: 'step_up_required' } });
    expect(sent()).toMatchObject({ path: `/v1/me/sessions/${REF}/revoke`, method: 'POST' });
    expect(sent().headers.get('x-bos-id-token')).toBe(ID_TOKEN);
    expect(sent().headers.get('x-session-ref')).toBe(SESSION_REF);
  });

  it('sends the ID token and current ref when revoking all other sessions', async () => {
    fetchMock.mockResolvedValueOnce(reply({ revoked: 1 }));
    const response = await others.POST(
      request('https://portal.test/api/me/sessions/revoke-others'),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revoked: 1 });
    expect(sent()).toMatchObject({ path: '/v1/me/sessions/revoke-others', method: 'POST' });
    expect(sent().headers.get('x-bos-id-token')).toBe(ID_TOKEN);
    expect(sent().headers.get('x-session-ref')).toBe(SESSION_REF);
  });

  it('refuses a cross-site request and a malformed ref before the API', async () => {
    const crossSite = await revoke.POST(
      request('https://portal.test/api/me/sessions/revoke', 'https://evil.test'),
      {
        params: Promise.resolve({ ref: REF }),
      },
    );
    expect(crossSite.status).toBe(403);
    expect(seen.getSession).not.toHaveBeenCalled();

    const malformed = await revoke.POST(request('https://portal.test/api/me/sessions/revoke'), {
      params: Promise.resolve({ ref: 'xyz' }),
    });
    expect(malformed.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the validated recent sign-ins', async () => {
    const signIn = {
      at: '2026-12-15T00:00:00.000Z',
      app: 'portal',
      browser: 'Chrome 131',
      system: 'Windows',
      ip: null,
    };
    fetchMock.mockResolvedValueOnce(reply([signIn]));
    const response = await signIns.GET();
    expect(await response.json()).toEqual([signIn]);
    expect(sent()).toMatchObject({ path: '/v1/me/sign-ins', method: 'GET' });
  });
});
