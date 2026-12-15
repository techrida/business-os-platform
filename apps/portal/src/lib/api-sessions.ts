import 'server-only';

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

import { ApiError, apiFetch } from './api';
import { sessionRef, sessionTimes, type Session } from './session';

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function call<T>(
  session: Pick<Session, 'accessToken'>,
  method: string,
  path: string,
  schema: z.ZodType<T> | null,
  init: { body?: unknown; idToken?: string | undefined; currentRef?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.idToken) headers['x-bos-id-token'] = init.idToken;
  if (init.currentRef) headers[SESSION_REF_HEADER] = init.currentRef;
  const res = await apiFetch(session, path, {
    method,
    headers,
    redirect: 'error',
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const body = await readBody(res);
  const label = `${method} ${path}`;
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  if (schema === null) return undefined as T;
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(502, `${label} returned an invalid body`);
  return parsed.data;
}

export const listMySessions = (session: Session): Promise<SessionDto[]> =>
  call(session, 'GET', '/v1/me/sessions', z.array(SessionDtoSchema), {
    currentRef: sessionRef(session.id),
  });

export const revokeMySession = (
  session: Session,
  ref: string,
  idToken: string | undefined,
): Promise<void> =>
  call(session, 'POST', `/v1/me/sessions/${encodeURIComponent(ref)}/revoke`, null, {
    idToken,
    currentRef: sessionRef(session.id),
  });

export const revokeMyOtherSessions = (
  session: Session,
  idToken: string | undefined,
): Promise<RevokeOthersResult> =>
  call(session, 'POST', '/v1/me/sessions/revoke-others', RevokeOthersResultSchema, {
    idToken,
    currentRef: sessionRef(session.id),
  });

export const listMySignIns = (session: Session): Promise<SignInDto[]> =>
  call(session, 'GET', '/v1/me/sign-ins', z.array(SignInDtoSchema));

/** Reports a new session to the sign-in log. Called by the callback with the new access token only. */
export const recordSignIn = (
  session: Pick<Session, 'accessToken'>,
  body: RecordSignInBody,
): Promise<void> => call(session, 'POST', '/v1/me/sign-ins', null, { body });

/**
 * The API's list with start and last-seen times taken from this app's own records (the API cannot read them).
 * Sessions of the other app keep the API's values.
 */
export async function sessionsWithTimes(
  session: Session,
  app: 'workspace' | 'portal',
): Promise<SessionDto[]> {
  const list = await listMySessions(session);
  const times = await sessionTimes(list.filter((item) => item.app === app).map((item) => item.ref));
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
