import { cookies } from 'next/headers';

import {
  beginLogin,
  LOGIN_COOKIE,
  LOGIN_COOKIE_MAX_AGE,
  SIGNED_IN_COOKIE,
  SIGNED_OUT_COOKIE,
} from '@/lib/oidc';
import { checkLoginRateLimit } from '@/lib/rate-limit';
import { safeReturnTo, SESSION_COOKIE } from '@/lib/session';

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

export async function GET(req: Request): Promise<Response> {
  // CR-03: before beginLogin, so a blocked request writes no OIDC state to Valkey and no cookie.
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
  // Once this browser has signed in here, or signed out without ending the ZITADEL session (R2-001), every login
  // asks for the password again whatever the link said. A session that idled out must not come back through the
  // ZITADEL session that outlived it, by reload, new tab, Back or any plain /auth/login link. The session cookie
  // counts too: it outlives an idled-out record, and a browser signed in before SIGNED_IN_COOKIE existed has only it.
  const reauth = [SIGNED_IN_COOKIE, SIGNED_OUT_COOKIE, SESSION_COOKIE].some(
    (name) => jar.get(name)?.value,
  );
  const prompt = reauth ? 'login' : parsePrompt(params.get('prompt'));
  const maxAge = reauth ? 0 : parseMaxAge(params.get('max_age'));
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
