import 'server-only';

import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from './api';
import { getEnv } from './env';
import { getSession, type Session } from './session';
import {
  SESSION_UNAVAILABLE_MESSAGE,
  SessionUnavailableError,
} from './session-unavailable';
import { STEP_UP_REQUIRED } from './step-up';

/**
 * Route Handler plumbing for the profile dialog's routes (`/api/me/**`, `/api/images/**`), the same shape as the
 * workspace's lib/bff.ts: every answer is JSON `{ error: { message, code? } }`, never the API's own words.
 */

const NO_STORE = { 'cache-control': 'no-store' } as const;

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

export function sessionUnavailableResponse(): Response {
  return Response.json(
    { error: { message: SESSION_UNAVAILABLE_MESSAGE } },
    { status: 503, headers: { ...NO_STORE, 'retry-after': '1' } },
  );
}

/**
 * The session, or a 401/503 JSON response the handler returns as is. A handler never redirects, because `fetch` from
 * the browser would follow the redirect into the login HTML. `getSession` only ever returns a customer or vendor.
 */
export async function routeSession(): Promise<Session | Response> {
  let session: Session | null;
  try {
    session = await getSession();
  } catch (err) {
    if (err instanceof SessionUnavailableError) return sessionUnavailableResponse();
    throw err;
  }
  if (!session) return jsonResponse({ error: { message: 'Sign in to continue.' } }, 401);
  return session;
}

/**
 * Route Handlers do not get the origin check Next runs for Server Actions, so a state-changing
 * handler calls this. The `__Host-` cookie is `SameSite=Lax`, which already stops cross-site
 * POSTs; this is the second wall.
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  return origin !== null && origin === new URL(getEnv().PORTAL_PUBLIC_URL).origin;
}

export function forbiddenOrigin(): Response {
  return jsonResponse({ error: { message: 'This request did not come from the portal.' } }, 403);
}

const CLIENT_MESSAGES: Readonly<Record<number, string>> = {
  400: 'Check the highlighted fields and try again.',
  401: 'Sign in to continue.',
  403: 'You do not have permission to do that.',
  404: 'That was not found.',
  409: 'This changed at the same time. Reload and try again.',
};

/**
 * Maps a thrown API failure to a JSON response the browser code can show as is. Client errors keep their status in
 * our own words; the API's 503 `db_busy` keeps its wait; anything else (API down, 5xx, a broken answer) is a 502.
 */
export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (err.status === 503 && parsed.success && parsed.data.error.code === 'db_busy') {
      const wait = parsed.data.error.details?.retryAfterSeconds;
      const seconds = typeof wait === 'number' && wait > 0 ? Math.ceil(wait) : 1;
      return Response.json(
        { error: { message: 'Busy, please try again.' } },
        { status: 503, headers: { ...NO_STORE, 'retry-after': String(seconds) } },
      );
    }
    if (err.status >= 400 && err.status < 500) {
      const message = CLIENT_MESSAGES[err.status] ?? 'That did not work. Try again.';
      return jsonResponse({ error: { message } }, err.status);
    }
  }
  return jsonResponse({ error: { message: 'The platform did not respond. Try again.' } }, 502);
}

/** True only for the API's 401 whose error body carries `code: 'step_up_required'`. */
export function isStepUpRequired(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 401) return false;
  const parsed = ErrorBodySchema.safeParse(err.body);
  return parsed.success && parsed.data.error.code === STEP_UP_REQUIRED;
}
