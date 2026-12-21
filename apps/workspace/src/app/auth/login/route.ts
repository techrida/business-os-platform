import { cookies } from 'next/headers';

import { beginLogin, LOGIN_COOKIE, LOGIN_COOKIE_MAX_AGE, SIGNED_OUT_COOKIE } from '@/lib/oidc';
import { checkLoginRateLimit } from '@/lib/rate-limit';
import { safeReturnTo } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// These values come from the query string, so they are attacker-controlled. Anything that does
// not pass is dropped rather than rejected: the user still gets the normal login screen.
const ALLOWED_PROMPTS = ['login', 'none', 'consent', 'select_account'] as const;
type Prompt = (typeof ALLOWED_PROMPTS)[number];

// 1 to 200 characters, none of them control characters (newlines, NUL, DEL). Non-ASCII is fine
// because real e-mail addresses contain it.
const LOGIN_HINT = /^[^\p{Cc}]{1,200}$/u;

function parsePrompt(raw: string | null): Prompt | undefined {
  return ALLOWED_PROMPTS.find((p) => p === raw);
}

// OIDC max_age in seconds, at most one day (beginLogin checks the same bound again). Digits only,
// so '0x10', '1e3', '1.5' and ' 0' never reach Number().
const MAX_AGE_LIMIT = 86_400;

function parseMaxAge(raw: string | null): number | undefined {
  if (raw === null || !/^\d{1,5}$/.test(raw)) return undefined;
  const value = Number(raw);
  return value <= MAX_AGE_LIMIT ? value : undefined;
}

function parseLoginHint(raw: string | null): string | undefined {
  return raw !== null && LOGIN_HINT.test(raw) ? raw : undefined;
}

// Set by /auth/callback during one-time recovery from an expired/unbound state (delayed MFA).
const RECOVERY_COOKIE = '__Host-bos_login_recovery';

export async function GET(req: Request): Promise<Response> {
  // CR-03: before beginLogin, so a blocked request gets no login cookie.
  const limit = await checkLoginRateLimit(req);
  if (!limit.allowed) {
    // Without this a 429 leaves no server trace. Only the delay: no client IP, no session id.
    console.warn(
      JSON.stringify({ event: 'auth.login_rate_limited', retryAfter: limit.retryAfter }),
    );
    return new Response('Too many sign-in attempts. Try again shortly.', {
      status: 429,
      headers: {
        'retry-after': String(limit.retryAfter),
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
      },
    });
  }

  const params = new URL(req.url).searchParams;
  const jar = await cookies();
  const loginHint = parseLoginHint(params.get('login_hint'));
  // R2-001: this marker is set only when sign-out could not end the ZITADEL session, and it alone must make the
  // next login ask for the password again, whatever prompt the link carried.
  const forceLogin = Boolean(jar.get(SIGNED_OUT_COOKIE)?.value);
  // During one-time callback recovery (expired state after delayed MFA), omit default select_account so ZITADEL
  // can finish silently using the session it just created instead of stopping at /accounts.
  const recovering = Boolean(jar.get(RECOVERY_COOKIE)?.value);
  // A plain /auth/login asks ZITADEL for its account chooser (/ui/v2/login/accounts): it offers the accounts this
  // device already knows and falls back to /loginname when there are none. A login_hint leaves nothing to choose,
  // so ZITADEL resolves the hint directly. A session past IDLE_SECONDS is still caught at callback by
  // IdleSignInError (X-C06), which sends the browser back with ?prompt=login&max_age=0.
  const requestedPrompt = parsePrompt(params.get('prompt'));
  const prompt = forceLogin
    ? 'login'
    : (requestedPrompt ?? (loginHint === undefined && !recovering ? 'select_account' : undefined));
  const maxAge = forceLogin ? 0 : parseMaxAge(params.get('max_age'));
  // A second tab signing in reuses this browser's binding, so neither tab's callback is orphaned.
  const existingBinding = jar.get(LOGIN_COOKIE)?.value;
  // Spread instead of `key: undefined`: the tsconfig has exactOptionalPropertyTypes on.
  const { url, binding } = await beginLogin({
    ...(existingBinding !== undefined && { binding: existingBinding }),
    ...(loginHint !== undefined && { loginHint }),
    ...(prompt !== undefined && { prompt }),
    ...(maxAge !== undefined && { maxAge }),
    ...(prompt === 'login' && { freshSignIn: true }),
    // Open-redirect guard: only a same-origin relative path survives, everything else is '/'.
    returnTo: safeReturnTo(params.get('returnTo')),
  });
  // CR-01: the callback only completes in the browser holding this cookie. SameSite=Lax still
  // sends it on the top-level GET redirect back from ZITADEL.
  jar.set(LOGIN_COOKIE, binding, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: LOGIN_COOKIE_MAX_AGE,
  });
  // 303 so the browser always follows with GET, and nothing caches the one-time state URL.
  return new Response(null, {
    status: 303,
    headers: { location: url.toString(), 'cache-control': 'no-store' },
  });
}
