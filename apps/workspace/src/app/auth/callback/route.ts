import { cookies } from 'next/headers';

import { ApiError, getMe } from '@/lib/api';
import { recordSignIn } from '@/lib/api-sessions';
import { readLoginDiagBinding } from '@/lib/diag-binding';
import { getEnv } from '@/lib/env';
import {
  awaitLoginOutcome,
  completeLogin,
  foreignIssuer,
  IdleSignInError,
  LOGIN_COOKIE,
  LOGIN_COOKIE_MAX_AGE,
  LoginBindingError,
  type LoginOutcome,
  LoginRetryLaterError,
  LoginStateExpiredError,
  settleLogin,
  SIGNED_IN_COOKIE,
  SIGNED_IN_COOKIE_MAX_AGE,
  SIGNED_OUT_COOKIE,
  SignInRejectedError,
  StaleSignInError,
} from '@/lib/oidc';
import { clientIp } from '@/lib/rate-limit';
import {
  createSession,
  destroySession,
  getSession,
  SESSION_COOKIE,
  sessionRef,
  setSessionCookie,
} from '@/lib/session';
import { SESSION_UNAVAILABLE_MESSAGE, SessionUnavailableError } from '@/lib/session-unavailable';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Redirects are built against the public URL, not req.url: behind Caddy the request reaches
// Next over plain http on an internal host, so req.url would point at the wrong origin.
function redirectTo(path: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      location: new URL(path, getEnv().WORKSPACE_PUBLIC_URL).toString(),
      'cache-control': 'no-store',
    },
  });
}

// A short-lived browser marker bounds automatic recovery to one fresh login attempt.
const RECOVERY_COOKIE = '__Host-bos_login_recovery';
const RECOVERY_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax' as const,
  path: '/',
};

const CALLBACK_FAILED = '/auth/error?code=callback_failed';

type CookieJar = Awaited<ReturnType<typeof cookies>>;

/**
 * The cookies and redirect for an outcome. The callback that redeemed the state and a twin that raced it both
 * finish here, so the browser ends up the same whichever response it keeps.
 */
async function finish(jar: CookieJar, outcome: LoginOutcome): Promise<Response> {
  // ZITADEL now holds a session for this browser, even if the outcome refuses access: from here on every login
  // asks for the password (see SIGNED_IN_COOKIE).
  if (outcome.signedIn) {
    jar.set(SIGNED_IN_COOKIE, '1', {
      ...RECOVERY_COOKIE_OPTIONS,
      maxAge: SIGNED_IN_COOKIE_MAX_AGE,
    });
  }
  if (outcome.sessionId !== undefined) {
    await setSessionCookie(outcome.sessionId);
    jar.set(RECOVERY_COOKIE, '', { ...RECOVERY_COOKIE_OPTIONS, maxAge: 0 });
    // Signed in again: SIGNED_IN_COOKIE carries on from here.
    if (jar.get(SIGNED_OUT_COOKIE)?.value) {
      jar.set(SIGNED_OUT_COOKIE, '', { ...RECOVERY_COOKIE_OPTIONS, maxAge: 0 });
    }
  }
  return redirectTo(outcome.location ?? CALLBACK_FAILED);
}

/**
 * A store could not answer. Retryable and uncached; no session or recovery cookie is touched, and the login cookie
 * expired at the top of GET is put back, so the retried callback can still claim the login or read its outcome.
 */
function retryLater(jar: CookieJar, binding: string | undefined): Response {
  if (binding) {
    jar.set(LOGIN_COOKIE, binding, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: LOGIN_COOKIE_MAX_AGE,
    });
  }
  return new Response(SESSION_UNAVAILABLE_MESSAGE, {
    status: 503,
    headers: {
      'cache-control': 'no-store',
      'retry-after': '1',
      'content-type': 'text/plain; charset=utf-8',
    },
  });
}

/** Log a correlation id only. Errors from the OIDC library can contain the code, state or tokens. */
function logFailure(event: string): void {
  console.error(JSON.stringify({ event, correlationId: crypto.randomUUID() }));
}

/** Best effort: a failed delete must not block the sign-in. The old record dies with its TTL. */
async function destroyPreviousSession(previousId: string | undefined): Promise<void> {
  if (!previousId) return;
  try {
    await destroySession(previousId);
  } catch (err) {
    // Only the error name: ioredis errors carry the command arguments.
    console.warn(
      JSON.stringify({
        event: 'auth.previous_session_destroy_failed',
        error: err instanceof Error ? err.name : 'unknown',
      }),
    );
  }
}

export async function GET(req: Request): Promise<Response> {
  const incoming = new URL(req.url);

  // CR-01: read the login binding cookie, then expire it whatever happens next, so each one
  // backs a single attempt. Same attributes as /auth/login set it with: browsers ignore a
  // `__Host-` Set-Cookie without Secure and Path=/, which would leave the old cookie in place.
  const jar = await cookies();
  const binding = jar.get(LOGIN_COOKIE)?.value;
  jar.set(LOGIN_COOKIE, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });

  // ZITADEL reports the user cancelling or a failed login as ?error=...&error_description=...
  // The description is untrusted text, so it is neither logged nor forwarded.
  if (incoming.searchParams.has('error')) {
    return redirectTo('/auth/error?code=idp_error');
  }

  // openid-client derives redirect_uri from the URL it is given and ZITADEL compares it with
  // the registered one. req.url has the internal scheme and host (see above), so keep only the
  // query (code, state) and graft it onto the configured redirect URI.
  const callbackUrl = new URL(getEnv().OIDC_REDIRECT_URI);
  callbackUrl.search = incoming.search;

  let login: Awaited<ReturnType<typeof completeLogin>>;
  try {
    // Throws before any token request when the binding cookie is missing or foreign.
    login = await completeLogin(callbackUrl, binding);
  } catch (err) {
    // A binding miss is also a password reset finished in another browser: ZITADEL completes the auth request this
    // browser never started. The code is never exchanged; the browser starts its own sign-in.
    if (err instanceof LoginBindingError) {
      // Kept apart from callback_failed so a forged callback still leaves a trace.
      console.warn(
        JSON.stringify({ event: 'auth.callback_unbound', correlationId: crypto.randomUUID() }),
      );
    }
    if (err instanceof LoginStateExpiredError || err instanceof LoginBindingError) {
      return alreadyUsed(jar, callbackUrl, binding);
    }
    if (err instanceof LoginRetryLaterError) return retryLater(jar, binding);
    // X-C06: not a failure; the browser goes back for the password and returns to the same page.
    if (err instanceof IdleSignInError) {
      console.warn(
        JSON.stringify({ event: 'auth.idle_sign_in', correlationId: crypto.randomUUID() }),
      );
      return redirectTo(err.location);
    }
    // X-C06, R-20: the sign-in check failed closed. The reason is logged, never shown.
    if (err instanceof SignInRejectedError) {
      console.warn(
        JSON.stringify({
          event: 'auth.sign_in_rejected',
          reason: err.reason,
          correlationId: crypto.randomUUID(),
        }),
      );
      return redirectTo(CALLBACK_FAILED);
    }
    // A refused stale sign-in gets its own event: a ZITADEL clock running behind ours would look like this too.
    logFailure(err instanceof StaleSignInError ? 'auth.stale_sign_in' : 'auth.callback_failed');
    return redirectTo(CALLBACK_FAILED);
  }

  // This request redeemed the state. A twin that raced it (a double submit on the login page) waits for the
  // outcome recorded below and finishes the same way, so the browser lands here whichever response it keeps.
  const ip = clientIp(req.headers);
  const outcome = await signIn(jar, login, {
    ip: ip === 'unknown' ? null : ip,
    userAgent: req.headers.get('user-agent'),
  });
  // completeLogin only returns when `binding` matched the stored login.
  try {
    await settleLogin(incoming.searchParams.get('state') ?? '', binding ?? '', outcome);
  } catch (err) {
    // Only the error name: ioredis errors carry the command arguments. A twin then starts over.
    console.warn(
      JSON.stringify({
        event: 'auth.callback_settle_failed',
        error: err instanceof Error ? err.name : 'unknown',
      }),
    );
  }
  return finish(jar, outcome);
}

/** What the redeeming callback does once ZITADEL has signed the browser in. Never throws. */
async function signIn(
  jar: CookieJar,
  { tokens, sub, returnTo, passwordCheckSkipped }: Awaited<ReturnType<typeof completeLogin>>,
  seen: { ip: string | null; userAgent: string | null },
): Promise<LoginOutcome> {
  try {
    // Fixation and leftovers: the login succeeded at the identity provider, so the record this browser held
    // before (another user, or the same one again) goes now, before anything below can send the person
    // elsewhere (no access, wrong app) and leave that record alive.
    await destroyPreviousSession(jar.get(SESSION_COOKIE)?.value);
    // The API is the authority on org and roles, not the token claims.
    const me = await getMe({ accessToken: tokens.accessToken });
    // X-C06 Q1: the password check was skipped because the API refused this caller; granting access now is a
    // mismatch, and a skipped check must never end in a session.
    if (passwordCheckSkipped === true) {
      logFailure('auth.password_check_skip_mismatch');
      return { signedIn: true };
    }
    const diagBinding = await readLoginDiagBinding(
      tokens.accessToken,
      { sub, orgKind: me.orgKind },
      me,
    );
    const sessionId = await createSession(
      {
        sub,
        orgId: me.organizationId,
        orgKind: me.orgKind,
        roles: me.roles,
        ...tokens,
        ...(diagBinding !== undefined ? { diagBinding } : {}),
      },
      seen,
    );
    await logSignIn(tokens.accessToken, sessionId, seen);
    // returnTo went through safeReturnTo in /auth/login and was stored server-side with the state.
    return { signedIn: true, location: returnTo, sessionId };
  } catch (err) {
    // CR-02: the API answers 403 for staff without a project role. That is a valid login with
    // no access, not a failure: no session is created, and /no-access renders without one. Its
    // Sign out posts to /auth/logout, which ends the ZITADEL session, so there is no silent
    // re-login loop.
    if (err instanceof ApiError && err.status === 403) {
      return { signedIn: true, location: '/no-access' };
    }
    logFailure('auth.callback_failed');
    return { signedIn: true };
  }
}

/** Adds the new session to the person's sign-in log (C08). Best effort: a failure never fails the sign-in. */
async function logSignIn(
  accessToken: string,
  sessionId: string,
  seen: { ip: string | null; userAgent: string | null },
): Promise<void> {
  try {
    await recordSignIn(
      { accessToken },
      {
        app: 'workspace',
        sessionRef: sessionRef(sessionId),
        ip: seen.ip === null ? null : seen.ip.slice(0, 64),
        userAgent: seen.userAgent === null ? null : seen.userAgent.slice(0, 500),
      },
    );
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'auth.sign_in_log_failed',
        status: err instanceof ApiError ? err.status : 'unknown',
      }),
    );
  }
}

/**
 * The state was already used, expired, missing or malformed, or belongs to a login this browser did not start (no
 * or another login cookie). Not an error page by itself: a double submit on the login page sends two callbacks for
 * one state, Back or a reload repeats one, and a reset link opened in another browser finishes the first browser's
 * login. In order:
 * - the twin of a callback that redeemed this state in this browser finishes like it (waiting if it still runs);
 * - a browser that is signed in goes on to the workspace;
 * - otherwise sign-in starts over once, quietly. The identity provider may also have completed MFA after our
 *   ten-minute transaction expired. On a first sign-in ZITADEL reuses its new session, so this needs no user
 *   input; once SIGNED_IN_COOKIE is set the retry asks for the password like every other login. A second miss
 *   within ten minutes shows the error rather than loop.
 * Never accepts the stale code or bypasses its checks.
 */
async function alreadyUsed(
  jar: CookieJar,
  callbackUrl: URL,
  binding: string | undefined,
): Promise<Response> {
  // Fails closed: without discovery the issuer cannot be checked.
  if (await foreignIssuer(callbackUrl).catch(() => true)) {
    logFailure('auth.callback_failed');
    return redirectTo(CALLBACK_FAILED);
  }
  let twin;
  try {
    twin = await awaitLoginOutcome(callbackUrl.searchParams.get('state'), binding);
  } catch (err) {
    if (err instanceof LoginRetryLaterError) return retryLater(jar, binding);
    throw err;
  }
  if (twin) return finish(jar, twin);

  let session;
  try {
    session = await getSession({ slide: false });
  } catch (err) {
    // The store could not say. Not a miss: keep the recovery attempt for a confirmed one.
    if (err instanceof SessionUnavailableError) return retryLater(jar, binding);
    session = null;
  }
  if (session) return redirectTo('/');

  if (!jar.get(RECOVERY_COOKIE)?.value) {
    jar.set(RECOVERY_COOKIE, '1', { ...RECOVERY_COOKIE_OPTIONS, maxAge: 600 });
    return redirectTo('/auth/login');
  }
  logFailure('auth.callback_failed');
  return redirectTo(CALLBACK_FAILED);
}
