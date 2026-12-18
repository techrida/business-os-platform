import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createSessionRouteHandlers,
  createSessionsClient,
  type SessionsClientSession,
} from './sessions-client';

class TestApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'TestApiError';
  }
}

const SESSION_REF = 'a'.repeat(64);
const REF = 'b'.repeat(64);
const ID_TOKEN = 'eyJ.id-token.sig';
const session: SessionsClientSession = { id: 'S'.repeat(43), accessToken: 'test-token' };
const dto = [
  {
    ref: REF,
    app: 'portal' as const,
    browser: 'Chrome 131',
    system: 'Windows',
    ip: '203.0.113.9',
    startedAt: null,
    lastSeenAt: null,
    current: true,
  },
  {
    ref: 'c'.repeat(64),
    app: 'workspace' as const,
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

const apiFetch =
  vi.fn<
    (
      session: Pick<SessionsClientSession, 'accessToken'>,
      path: string,
      init?: RequestInit,
    ) => Promise<Response>
  >();
const sessionTimes =
  vi.fn<
    (refs: readonly string[]) => Promise<Map<string, { createdAt: number; lastSeenAt: number }>>
  >();
const sessionRef = vi.fn<(id: string) => string>();
const meSession = vi.fn<(req?: Request) => Promise<SessionsClientSession | Response>>();
const readIdToken = vi.fn<(s: SessionsClientSession) => Promise<string | undefined>>();

const sessionsClient = createSessionsClient({
  apiFetch: (s, path, init) => apiFetch(s, path, init),
  createError: (status, message, body) => new TestApiError(status, message, body),
  errorStatus: (err) => (err instanceof TestApiError ? err.status : undefined),
  sessionRef: (id) => sessionRef(id),
  sessionTimes: (refs) => sessionTimes(refs),
});

const routes = createSessionRouteHandlers({
  app: 'portal',
  sessions: sessionsClient,
  meSession: (req) => meSession(req),
  readIdToken: (s) => readIdToken(s),
  meFailure: (err) =>
    err instanceof TestApiError
      ? reply(err.body ?? { error: { message: err.message } }, err.status)
      : reply({ error: { message: 'unexpected' } }, 500),
  jsonResponse: (body, status = 200) => reply(body, status),
  noContent: () => new Response(null, { status: 204 }),
});

function sent(index = 0) {
  const [, path, init] = apiFetch.mock.calls[index] ?? [];
  const headers = new Headers(init?.headers);
  return { path, method: init?.method ?? 'GET', headers };
}

beforeEach(() => {
  apiFetch.mockReset();
  sessionRef.mockReset().mockReturnValue(SESSION_REF);
  sessionTimes
    .mockReset()
    .mockResolvedValue(new Map([[REF, { createdAt: 1_700_000_000, lastSeenAt: 1_700_000_120 }]]));
  meSession.mockReset().mockResolvedValue(session);
  readIdToken.mockReset().mockResolvedValue(ID_TOKEN);
});

describe('createSessionsClient + createSessionRouteHandlers', () => {
  it('sends the current ref, fills this app times and leaves the other app times alone', async () => {
    apiFetch.mockResolvedValueOnce(reply(dto));
    const response = await routes.listSessions();
    const body = (await response.json()) as typeof dto;
    expect(response.status).toBe(200);
    expect(sent()).toMatchObject({ path: '/v1/me/sessions', method: 'GET' });
    expect(sent().headers.get('x-session-ref')).toBe(SESSION_REF);
    expect(body[0]).toMatchObject({
      startedAt: '2023-11-14T22:13:20.000Z',
      lastSeenAt: '2023-11-14T22:15:20.000Z',
    });
    expect(body[1]).toMatchObject({ startedAt: null, lastSeenAt: null });
    expect(sessionTimes).toHaveBeenCalledWith([REF]);
  });

  it('forwards the ID token and current ref and preserves a fresh-sign-in refusal', async () => {
    apiFetch.mockResolvedValueOnce(
      reply(
        {
          error: { code: 'step_up_required', message: 'again', correlationId: 'request-1' },
        },
        401,
      ),
    );
    const response = await routes.revokeSession(
      new Request('https://portal.test/api/me/sessions/revoke', { method: 'POST' }),
      { params: Promise.resolve({ ref: REF }) },
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: 'step_up_required' } });
    expect(sent()).toMatchObject({ path: `/v1/me/sessions/${REF}/revoke`, method: 'POST' });
    expect(sent().headers.get('x-bos-id-token')).toBe(ID_TOKEN);
    expect(sent().headers.get('x-session-ref')).toBe(SESSION_REF);
  });

  it('sends the ID token and current ref when revoking all other sessions', async () => {
    apiFetch.mockResolvedValueOnce(reply({ revoked: 1 }));
    const response = await routes.revokeOtherSessions(
      new Request('https://portal.test/api/me/sessions/revoke-others', { method: 'POST' }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revoked: 1 });
    expect(sent()).toMatchObject({ path: '/v1/me/sessions/revoke-others', method: 'POST' });
    expect(sent().headers.get('x-bos-id-token')).toBe(ID_TOKEN);
    expect(sent().headers.get('x-session-ref')).toBe(SESSION_REF);
  });

  it('refuses a blocked session check and a malformed ref before the API', async () => {
    meSession.mockResolvedValueOnce(reply({ error: { message: 'forbidden' } }, 403));
    const blocked = await routes.revokeSession(
      new Request('https://portal.test/api/me/sessions/revoke', { method: 'POST' }),
      { params: Promise.resolve({ ref: REF }) },
    );
    expect(blocked.status).toBe(403);
    expect(apiFetch).not.toHaveBeenCalled();

    const malformed = await routes.revokeSession(
      new Request('https://portal.test/api/me/sessions/revoke', { method: 'POST' }),
      { params: Promise.resolve({ ref: 'xyz' }) },
    );
    expect(malformed.status).toBe(400);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('returns the validated recent sign-ins', async () => {
    const signIn = {
      at: '2026-12-15T00:00:00.000Z',
      app: 'portal',
      browser: 'Chrome 131',
      system: 'Windows',
      ip: null,
    };
    apiFetch.mockResolvedValueOnce(reply([signIn]));
    const response = await routes.listSignIns();
    expect(await response.json()).toEqual([signIn]);
    expect(sent()).toMatchObject({ path: '/v1/me/sign-ins', method: 'GET' });
  });
});
