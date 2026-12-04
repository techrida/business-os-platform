import 'server-only';

import {
  type AddKeyKind,
  type AddKeyLink,
  AddKeyLinkSchema,
  type AuthenticatorAppSetup,
  AuthenticatorAppSetupSchema,
  type ChangeMyPassword,
  ErrorBodySchema,
  MY_PROFILE_ERROR_CODES,
  type MyProfile,
  MyProfileSchema,
  type MySecurity,
  MySecuritySchema,
  type UpdateMyName,
  type VerifyAuthenticatorApp,
} from '@bos/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from './api';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  isStepUpRequired,
  jsonResponse,
  routeSession,
  sessionUnavailableResponse,
} from './bff';
import { getEnv } from './env';
import { peekSession, type Session } from './session';
import { SessionUnavailableError } from './session-unavailable';
import { STEP_UP_REQUIRED } from './step-up';

/**
 * Server-only calls for the caller's own profile and sign-in methods (`/v1/me/profile`, `/v1/me/security`), and the
 * one way the `/api/me/**` route handlers answer a refusal. The API acts only on the signed-in person; nothing here
 * names a user. Same as the workspace's lib/api-me.ts.
 */

/** One path segment from a caller-supplied id: encoded, so `../` can never climb out of the route. */
const seg = (id: string): string => encodeURIComponent(id);

/** Codes the dialog reacts to beyond showing the message: an inline field error, a disabled control, a fresh sign-in. */
export type MeErrorCode =
  | (typeof MY_PROFILE_ERROR_CODES)[keyof typeof MY_PROFILE_ERROR_CODES]
  | typeof STEP_UP_REQUIRED
  | 'code_wrong'
  | 'app_exists';

const MESSAGES: Readonly<Record<MeErrorCode, string>> = {
  profile_locked: 'Your organisation does not let people change their name or picture.',
  current_password_wrong: 'The current password is not right.',
  password_policy: 'The new password does not meet the password rules.',
  last_second_factor:
    'Your organisation requires a second step. Add another before removing this one.',
  last_sign_in_method:
    'This is your only way to sign in. Set a password or add another passkey first.',
  method_not_allowed: 'Your organisation does not allow this kind of sign-in method.',
  step_up_required: 'Sign in again to change this.',
  code_wrong: 'That code did not match. Check the app and try again.',
  app_exists: 'You already have an authenticator app. Replace it instead.',
  no_password: "You don't have a password yet. Use 'Set a password' to get a link by email.",
  change_in_progress:
    'Another change to your sign-in methods is still running. Try again in a moment.',
};

const KNOWN = new Set<string>(Object.values(MY_PROFILE_ERROR_CODES));

/** The password rule ZITADEL's message names, when the API passed one on: one plain line, no markup. */
function policyMessage(message: string): string {
  const line = message.trim();
  return line !== '' && line.length <= 300 && !/[<>{}\n]/.test(line)
    ? line
    : MESSAGES.password_policy;
}

/**
 * Which call a refusal came from, for the two refusals the API sends without a code of their own: a wrong code on
 * verify (400) and an app that already exists on a plain start (409 `conflict`).
 */
export type MeRoute = 'verify' | 'start' | 'other';

/** The code a refused call means for the dialog, or null when the generic handling fits. */
function meCodeOf(err: unknown, route: MeRoute): MeErrorCode | null {
  if (isStepUpRequired(err)) return STEP_UP_REQUIRED;
  if (!(err instanceof ApiError)) return null;
  const parsed = ErrorBodySchema.safeParse(err.body);
  const code = parsed.success ? parsed.data.error.code : undefined;
  if (code !== undefined && KNOWN.has(code)) return code as MeErrorCode;
  if (route === 'verify' && err.status === 400) return 'code_wrong';
  if (route === 'start' && err.status === 409) return 'app_exists';
  return null;
}

/**
 * The route handlers' answer to a failed call: `{error:{code, message}}` for the codes the dialog acts on, in our
 * own words (the API's text is never passed on, except a plain password rule), else the shared `errorResponse`.
 */
export function meFailure(err: unknown, route: MeRoute = 'other'): Response {
  if (err instanceof SessionUnavailableError) return sessionUnavailableResponse();
  const code = meCodeOf(err, route);
  if (code === null) return errorResponse(err);
  const status = code === 'code_wrong' ? 400 : (err as ApiError).status;
  let message = MESSAGES[code];
  if (code === 'password_policy') {
    const parsed = ErrorBodySchema.safeParse((err as ApiError).body);
    if (parsed.success) message = policyMessage(parsed.data.error.message);
  }
  return jsonResponse({ error: { code, message } }, status);
}

/**
 * The session's OIDC ID token, the only token carrying `auth_time`, for the API's recent-sign-in check. A missing
 * record means no token: the API then answers `step_up_required`.
 */
export async function readIdToken(session: Session): Promise<string | undefined> {
  try {
    return (await peekSession(session.id))?.idToken;
  } catch (err) {
    // Only the error name: ioredis errors carry the command arguments (the session key and the stored tokens).
    console.warn(
      JSON.stringify({
        event: 'me.id_token_read_failed',
        error: err instanceof Error ? err.name : 'unknown',
      }),
    );
    throw new SessionUnavailableError();
  }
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

/**
 * One call. A refusal keeps the API's body for the code; a 2xx that breaks the contract is a 502 whose detail never
 * carries the body (it may hold the authenticator secret).
 */
async function call<T>(
  session: Session,
  method: string,
  path: string,
  schema: z.ZodType<T> | null,
  init: { body?: unknown; idToken?: string | undefined } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.idToken) headers['x-bos-id-token'] = init.idToken;
  // The API never redirects. A redirect would carry the ID token and the access token to wherever it points.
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

export const getMyProfile = (session: Session): Promise<MyProfile> =>
  call(session, 'GET', '/v1/me/profile', MyProfileSchema);

export const updateMyName = (session: Session, body: UpdateMyName): Promise<MyProfile> =>
  call(session, 'PUT', '/v1/me/profile/name', MyProfileSchema, { body });

export const getMySecurity = (session: Session): Promise<MySecurity> =>
  call(session, 'GET', '/v1/me/security', MySecuritySchema);

export const changeMyPassword = (session: Session, body: ChangeMyPassword): Promise<void> =>
  call(session, 'POST', '/v1/me/security/password', null, { body });

export const sendMyPasswordLink = (session: Session): Promise<void> =>
  call(session, 'POST', '/v1/me/security/password-link', null);

export const startAuthenticatorApp = (
  session: Session,
  replace: boolean,
  idToken: string | undefined,
): Promise<AuthenticatorAppSetup> =>
  call(session, 'POST', '/v1/me/security/authenticator-app', AuthenticatorAppSetupSchema, {
    body: { replace },
    idToken,
  });

export const verifyAuthenticatorApp = (
  session: Session,
  body: VerifyAuthenticatorApp,
): Promise<void> =>
  call(session, 'POST', '/v1/me/security/authenticator-app/verify', null, { body });

export const removeAuthenticatorApp = (
  session: Session,
  idToken: string | undefined,
): Promise<void> => call(session, 'DELETE', '/v1/me/security/authenticator-app', null, { idToken });

export const removePasskey = (
  session: Session,
  id: string,
  idToken: string | undefined,
): Promise<void> =>
  call(session, 'DELETE', `/v1/me/security/passkeys/${seg(id)}`, null, { idToken });

export const removeSecurityKey = (
  session: Session,
  id: string,
  idToken: string | undefined,
): Promise<void> =>
  call(session, 'DELETE', `/v1/me/security/security-keys/${seg(id)}`, null, { idToken });

/**
 * The sign-in host's page for a new key. The browser is sent there in a new tab, so the link must be https and on the
 * sign-in host this portal already trusts (the OIDC issuer's origin); anything else is a 502, never a redirect.
 */
export async function addKeyLink(
  session: Session,
  kind: AddKeyKind,
  idToken: string | undefined,
): Promise<AddKeyLink> {
  const path = `/v1/me/security/add-key/${kind}`;
  const link = await call(session, 'POST', path, AddKeyLinkSchema, { idToken });
  const url = new URL(link.url);
  if (url.protocol !== 'https:' || url.origin !== new URL(getEnv().OIDC_ISSUER).origin) {
    throw new ApiError(502, `POST ${path} named a page off the sign-in host`);
  }
  return link;
}

/** 204 with no body, for a change that answers nothing. */
export const noContent = (): Response =>
  new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });

/** The JSON body checked against a contract schema, or the 400 the route answers. */
export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T | Response> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return jsonResponse({ error: { message: 'The request could not be read.' } }, 400);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: { message: 'Check the highlighted fields and try again.' } }, 400);
  }
  return parsed.data;
}

/**
 * Origin (for a change), then the session. Route handlers get no origin check from Next; the cookie is
 * `SameSite=Lax`, so this is the second wall. A Response means stop and return it.
 */
export async function meSession(change?: Request): Promise<Session | Response> {
  if (change !== undefined && !isSameOrigin(change)) return forbiddenOrigin();
  return routeSession();
}
