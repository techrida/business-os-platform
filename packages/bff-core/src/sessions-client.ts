import {
  RevokeOthersResultSchema,
  SESSION_REF_HEADER,
  SessionDtoSchema,
  SignInDtoSchema,
  type RecordSignInBody,
  type RevokeOthersResult,
  type SessionDto,
  type SignInDto,
} from '@bos/contracts';
import { z } from 'zod';

import type { BffApp } from './session-store';

export interface SessionsClientSession {
  id: string;
  accessToken: string;
}

export interface SessionsClientDeps<TSession extends SessionsClientSession> {
  apiFetch: (
    session: Pick<TSession, 'accessToken'>,
    path: string,
    init?: RequestInit,
  ) => Promise<Response>;
  createError: (status: number, message: string, body?: unknown) => Error;
  errorStatus: (err: unknown) => number | undefined;
  sessionRef: (sessionId: string) => string;
  sessionTimes: (
    refs: readonly string[],
  ) => Promise<Map<string, { createdAt: number; lastSeenAt: number }>>;
}

export interface SessionsClient<TSession extends SessionsClientSession> {
  listMySessions: (session: TSession) => Promise<SessionDto[]>;
  revokeMySession: (session: TSession, ref: string, idToken: string | undefined) => Promise<void>;
  revokeMyOtherSessions: (
    session: TSession,
    idToken: string | undefined,
  ) => Promise<RevokeOthersResult>;
  listMySignIns: (session: TSession) => Promise<SignInDto[]>;
  recordSignIn: (session: Pick<TSession, 'accessToken'>, body: RecordSignInBody) => Promise<void>;
  sessionsWithTimes: (session: TSession, app: BffApp) => Promise<SessionDto[]>;
  logSignIn: (
    app: BffApp,
    accessToken: string,
    sessionId: string,
    seen: { ip: string | null; userAgent: string | null },
  ) => Promise<void>;
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export async function logSignIn(deps: {
  app: BffApp;
  accessToken: string;
  sessionId: string;
  seen: { ip: string | null; userAgent: string | null };
  recordSignIn: (session: { accessToken: string }, body: RecordSignInBody) => Promise<void>;
  sessionRef: (sessionId: string) => string;
  errorStatus: (err: unknown) => number | undefined;
}): Promise<void> {
  try {
    await deps.recordSignIn(
      { accessToken: deps.accessToken },
      {
        app: deps.app,
        sessionRef: deps.sessionRef(deps.sessionId),
        ip: deps.seen.ip === null ? null : deps.seen.ip.slice(0, 64),
        userAgent: deps.seen.userAgent === null ? null : deps.seen.userAgent.slice(0, 500),
      },
    );
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'auth.sign_in_log_failed',
        status: deps.errorStatus(err) ?? 'unknown',
      }),
    );
  }
}

export function createSessionsClient<TSession extends SessionsClientSession>(
  deps: SessionsClientDeps<TSession>,
): SessionsClient<TSession> {
  async function call<T>(
    session: Pick<TSession, 'accessToken'>,
    method: string,
    path: string,
    schema: z.ZodType<T> | null,
    init: { body?: unknown; idToken?: string | undefined; currentRef?: string } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.idToken) headers['x-bos-id-token'] = init.idToken;
    if (init.currentRef) headers[SESSION_REF_HEADER] = init.currentRef;
    const res = await deps.apiFetch(session, path, {
      method,
      headers,
      redirect: 'error',
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const body = await readBody(res);
    const label = `${method} ${path}`;
    if (!res.ok) throw deps.createError(res.status, `${label} failed with ${res.status}`, body);
    if (schema === null) return undefined as T;
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw deps.createError(502, `${label} returned an invalid body`);
    return parsed.data;
  }

  const listMySessions = (session: TSession): Promise<SessionDto[]> =>
    call(session, 'GET', '/v1/me/sessions', z.array(SessionDtoSchema), {
      currentRef: deps.sessionRef(session.id),
    });

  function seg(value: string): string {
    if (value === '.' || value === '..') {
      throw deps.createError(404, 'Invalid path segment');
    }
    return encodeURIComponent(value);
  }

  const revokeMySession = (
    session: TSession,
    ref: string,
    idToken: string | undefined,
  ): Promise<void> =>
    call(session, 'POST', `/v1/me/sessions/${seg(ref)}/revoke`, null, {
      idToken,
      currentRef: deps.sessionRef(session.id),
    });

  const revokeMyOtherSessions = (
    session: TSession,
    idToken: string | undefined,
  ): Promise<RevokeOthersResult> =>
    call(session, 'POST', '/v1/me/sessions/revoke-others', RevokeOthersResultSchema, {
      idToken,
      currentRef: deps.sessionRef(session.id),
    });

  const listMySignIns = (session: TSession): Promise<SignInDto[]> =>
    call(session, 'GET', '/v1/me/sign-ins', z.array(SignInDtoSchema));

  const recordSignIn = (
    session: Pick<TSession, 'accessToken'>,
    body: RecordSignInBody,
  ): Promise<void> => call(session, 'POST', '/v1/me/sign-ins', null, { body });

  async function sessionsWithTimes(session: TSession, app: BffApp): Promise<SessionDto[]> {
    const list = await listMySessions(session);
    const times = await deps.sessionTimes(
      list.filter((item) => item.app === app).map((item) => item.ref),
    );
    return list.map((item) => {
      const time = item.app === app ? times.get(item.ref) : undefined;
      return time === undefined
        ? item
        : {
            ...item,
            startedAt: new Date(time.createdAt * 1000).toISOString(),
            lastSeenAt: new Date(time.lastSeenAt * 1000).toISOString(),
          };
    });
  }

  const logSignInBound = (
    app: BffApp,
    accessToken: string,
    sessionId: string,
    seen: { ip: string | null; userAgent: string | null },
  ): Promise<void> =>
    logSignIn({
      app,
      accessToken,
      sessionId,
      seen,
      recordSignIn,
      sessionRef: deps.sessionRef,
      errorStatus: deps.errorStatus,
    });

  return {
    listMySessions,
    revokeMySession,
    revokeMyOtherSessions,
    listMySignIns,
    recordSignIn,
    sessionsWithTimes,
    logSignIn: logSignInBound,
  };
}

export interface SessionRouteHandlerDeps<TSession extends SessionsClientSession> {
  app: BffApp;
  sessions: Pick<
    SessionsClient<TSession>,
    'sessionsWithTimes' | 'revokeMyOtherSessions' | 'revokeMySession' | 'listMySignIns'
  >;
  meSession: (req?: Request) => Promise<TSession | Response>;
  readIdToken: (session: TSession) => Promise<string | undefined>;
  meFailure: (err: unknown) => Response;
  jsonResponse: (body: unknown, status?: number) => Response;
  noContent: () => Response;
}

export function createSessionRouteHandlers<TSession extends SessionsClientSession>(
  deps: SessionRouteHandlerDeps<TSession>,
) {
  return {
    listSessions: async (): Promise<Response> => {
      const session = await deps.meSession();
      if (session instanceof Response) return session;
      try {
        return deps.jsonResponse(await deps.sessions.sessionsWithTimes(session, deps.app));
      } catch (err) {
        return deps.meFailure(err);
      }
    },

    revokeOtherSessions: async (req: Request): Promise<Response> => {
      const session = await deps.meSession(req);
      if (session instanceof Response) return session;
      try {
        return deps.jsonResponse(
          await deps.sessions.revokeMyOtherSessions(session, await deps.readIdToken(session)),
        );
      } catch (err) {
        return deps.meFailure(err);
      }
    },

    revokeSession: async (
      req: Request,
      { params }: { params: Promise<{ ref: string }> },
    ): Promise<Response> => {
      const session = await deps.meSession(req);
      if (session instanceof Response) return session;
      const { ref } = await params;
      if (!/^[0-9a-f]{64}$/.test(ref)) {
        return deps.jsonResponse({ error: { message: 'That is not a session.' } }, 400);
      }
      try {
        await deps.sessions.revokeMySession(session, ref, await deps.readIdToken(session));
        return deps.noContent();
      } catch (err) {
        return deps.meFailure(err);
      }
    },

    listSignIns: async (): Promise<Response> => {
      const session = await deps.meSession();
      if (session instanceof Response) return session;
      try {
        return deps.jsonResponse(await deps.sessions.listMySignIns(session));
      } catch (err) {
        return deps.meFailure(err);
      }
    },
  };
}
