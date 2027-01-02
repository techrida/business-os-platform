import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

// The libs are mocked: these tests cover what the route handlers decide (what they pass on,
// where they redirect, what they log), not OIDC or Valkey, which U5a tests on their side.
const m = vi.hoisted(() => ({
  beginLogin: vi.fn(),
  completeLogin: vi.fn(),
  awaitLoginOutcome: vi.fn(),
  foreignIssuer: vi.fn(),
  settleLogin: vi.fn(),
  endSessionUrl: vi.fn(),
  getMe: vi.fn(),
  readLoginDiagBinding: vi.fn(),
  recordSignIn: vi.fn(),
  sessionRef: vi.fn(),
  createSession: vi.fn(),
  setSessionCookie: vi.fn(),
  clearSessionCookie: vi.fn(),
  getSession: vi.fn(),
  peekSession: vi.fn(),
  destroySession: vi.fn(),
  safeReturnTo: vi.fn(),
  cookies: vi.fn(),
  cookieSet: vi.fn(),
}));

// Stands in for the real ApiError (api.ts imports server-only), so `instanceof` still works.
const { ApiError } = vi.hoisted(() => ({
  ApiError: class ApiError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  },
}));

/** The request's cookies, as `cookies().get()` sees them. Reset per test. */
let requestCookies = new Map<string, string>();

const {
  IdleSignInError,
  LoginBindingError,
  LoginRetryLaterError,
  LoginStateExpiredError,
  SignInRejectedError,
  StaleSignInError,
} = vi.hoisted(() => ({
  IdleSignInError: class extends Error {
    constructor(readonly location: string) {
      super('idle');
    }
  },
  LoginBindingError: class extends Error {},
  LoginRetryLaterError: class extends Error {},
  LoginStateExpiredError: class extends Error {},
  SignInRejectedError: class extends Error {
    constructor(readonly reason: string) {
      super('rejected');
    }
  },
  StaleSignInError: class extends Error {},
}));

vi.mock('@/lib/oidc', () => ({
  IdleSignInError,
  LoginBindingError,
  LoginRetryLaterError,
  LoginStateExpiredError,
  SignInRejectedError,
  StaleSignInError,
  // Pinned to the literal here and in oidc.test.ts, so a renamed constant fails one of them.
  LOGIN_COOKIE: '__Host-bos_portal_login',
  LOGIN_COOKIE_MAX_AGE: 600,
  SIGNED_OUT_COOKIE: '__Host-bos_portal_signed_out',
  SIGNED_OUT_COOKIE_MAX_AGE: 2_592_000,
  SIGNED_IN_COOKIE: '__Host-bos_portal_signed_in',
  SIGNED_IN_COOKIE_MAX_AGE: 2_592_000,
  beginLogin: m.beginLogin,
  completeLogin: m.completeLogin,
  awaitLoginOutcome: m.awaitLoginOutcome,
  foreignIssuer: m.foreignIssuer,
  settleLogin: m.settleLogin,
  endSessionUrl: m.endSessionUrl,
}));
vi.mock('next/headers', () => ({ cookies: m.cookies }));
vi.mock('@/lib/api', () => ({ ApiError, getMe: m.getMe }));
vi.mock('@/lib/api-sessions', () => ({ recordSignIn: m.recordSignIn }));
vi.mock('@/lib/diag-binding', () => ({ readLoginDiagBinding: m.readLoginDiagBinding }));
vi.mock('@/lib/session', () => ({
  // Pinned to the literal, like LOGIN_COOKIE: logout reads this cookie itself.
  SESSION_COOKIE: '__Host-bos_portal_session',
  sessionRef: m.sessionRef,
  createSession: m.createSession,
  setSessionCookie: m.setSessionCookie,
  clearSessionCookie: m.clearSessionCookie,
  getSession: m.getSession,
  peekSession: m.peekSession,
  destroySession: m.destroySession,
  safeReturnTo: m.safeReturnTo,
}));
vi.mock('@/lib/env', () => ({
  getEnv: () => ({
    PORTAL_PUBLIC_URL: 'https://portal.localhost',
    OIDC_REDIRECT_URI: 'https://portal.localhost/auth/callback',
  }),
}));

import { GET as callbackGET } from './callback/route';
import { GET as loginGET } from './login/route';
import { GET as logoutGET, POST as logoutPOST } from './logout/route';
import { GET as healthzGET } from '../healthz/route';
import { __resetLoginRateLimitForTests } from '@/lib/rate-limit';

const ORIGIN = 'https://portal.localhost';
const ACCESS = 'secret-access-token';
const REFRESH = 'secret-refresh-token';
const ID_TOKEN = 'secret-id-token';
const LOGIN_COOKIE = '__Host-bos_portal_login';
const SESSION_COOKIE = '__Host-bos_portal_session';
const SIGNED_OUT_COOKIE = '__Host-bos_portal_signed_out';
const SIGNED_IN_COOKIE = '__Host-bos_portal_signed_in';
/** The signed-in marker writes, as [value, maxAge] pairs. */
const signedInWrites = (): [unknown, number | undefined][] =>
  (m.cookieSet.mock.calls as unknown[][])
    .filter((c) => c[0] === SIGNED_IN_COOKIE)
    .map((c) => [c[1], (c[2] as { maxAge?: number }).maxAge]);
/** The signed-out marker writes, as [value, maxAge] pairs. */
const signedOutWrites = (): [unknown, number | undefined][] =>
  (m.cookieSet.mock.calls as unknown[][])
    .filter((c) => c[0] === SIGNED_OUT_COOKIE)
    .map((c) => [c[1], (c[2] as { maxAge?: number }).maxAge]);
const SESSION_ID = 's'.repeat(43);
const BINDING = 'b'.repeat(43);
const LOGIN_COOKIE_ATTRS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
const PARTY_ID = '00000000-0000-4000-8000-0000000000aa';
/** What /v1/me answers for a portal user: a customer org that maps to a party (ADR 0027). */
const CUSTOMER_ME = { organizationId: 'org-1', orgKind: 'customer', partyId: PARTY_ID, roles: [] };

beforeEach(() => {
  vi.resetAllMocks();
  __resetLoginRateLimitForTests();
  // No twin outcome and no session unless a test says so.
  m.awaitLoginOutcome.mockResolvedValue(null);
  m.foreignIssuer.mockResolvedValue(false);
  m.settleLogin.mockResolvedValue(undefined);
  m.getSession.mockResolvedValue(null);
  m.readLoginDiagBinding.mockResolvedValue(undefined);
  // Same contract as the real one: a same-origin relative path survives, anything else is '/'.
  m.safeReturnTo.mockImplementation((raw: string | null | undefined) =>
    raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\') ? raw : '/',
  );
  m.sessionRef.mockReturnValue('d'.repeat(64));
  m.beginLogin.mockResolvedValue({
    url: new URL('https://idp.example/oauth/v2/authorize?state=abc'),
    binding: BINDING,
  });
  requestCookies = new Map();
  m.cookies.mockResolvedValue({
    get: (name: string) => {
      const value = requestCookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: m.cookieSet,
  });
});

/** Every cookie name the handler wrote to the response, directly or through the session lib. */
function cookiesWritten(): string[] {
  return [
    ...m.cookieSet.mock.calls.map((c) => String(c[0])),
    ...(m.setSessionCookie.mock.calls.length > 0 ? ['__Host-bos_portal_session'] : []),
  ];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /auth/login', () => {
  const call = (qs = '') => loginGET(new Request(`${ORIGIN}/auth/login${qs}`));

  it('redirects to the authorization URL with 303', async () => {
    const res = await call();
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://idp.example/oauth/v2/authorize?state=abc');
  });

  it('a second sign-in in the same browser reuses the login cookie it already holds', async () => {
    await call();
    expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('binding');

    m.beginLogin.mockClear();
    m.cookieSet.mockClear();
    requestCookies.set(LOGIN_COOKIE, BINDING);
    await call();
    expect(m.beginLogin).toHaveBeenCalledWith(expect.objectContaining({ binding: BINDING }));
    expect(m.cookieSet).toHaveBeenCalledWith(LOGIN_COOKIE, BINDING, {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 600,
    });
  });

  // CR-01: the callback only completes in the browser that holds this cookie.
  it('sets the __Host-bos_portal_login binding cookie: HttpOnly, Secure, SameSite=Lax, Path=/, 10 minutes', async () => {
    const res = await call();
    expect(res.status).toBe(303);
    expect(m.cookieSet).toHaveBeenCalledTimes(1);
    expect(m.cookieSet).toHaveBeenCalledWith(LOGIN_COOKIE, BINDING, {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 600,
    });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  // Built for ZITADEL's account chooser: a plain /auth/login lets the IdP offer the accounts this device already
  // knows (/ui/v2/login/accounts) before it asks for an e-mail at /loginname.
  it.each([
    ['no cookie', () => undefined],
    ['the signed-in marker', () => requestCookies.set(SIGNED_IN_COOKIE, '1')],
    ['the session cookie', () => requestCookies.set(SESSION_COOKIE, SESSION_ID)],
  ] as [string, () => void][])(
    'asks for prompt=select_account with %s, and sends neither max_age nor freshSignIn',
    async (_label, arrange) => {
      arrange();
      await call();
      expect(m.beginLogin.mock.calls[0]?.[0]).toMatchObject({ prompt: 'select_account' });
      expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('maxAge');
      expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('freshSignIn');
    },
  );

  // Callback recovery (expired state after delayed MFA) lets ZITADEL reuse the just-created session silently.
  it('omits default select_account during callback recovery', async () => {
    requestCookies.set('__Host-bos_portal_login_recovery', '1');
    await call();
    expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('prompt');
    expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('maxAge');
    expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('freshSignIn');
  });

  // R2-001: after a sign-out that left the ZITADEL session alive, picking the remembered account must not sign
  // the person straight back in.
  it.each(['?prompt=none', '?prompt=select_account', ''])(
    'forces prompt=login, max_age=0 and a fresh sign-in while the signed-out marker is set (%s)',
    async (qs) => {
      requestCookies.set(SIGNED_OUT_COOKIE, '1');
      await call(qs);
      expect(m.beginLogin.mock.calls[0]?.[0]).toMatchObject({
        prompt: 'login',
        maxAge: 0,
        freshSignIn: true,
      });
    },
  );

  // The profile dialog's step-up (K7) for a factor change: a fresh sign-in with auth_time reported.
  it('passes max_age=0 through as a number for step-up (K7), and asks for a fresh sign-in', async () => {
    await call('?prompt=login&max_age=0');
    expect(m.beginLogin.mock.calls[0]?.[0]).toMatchObject({
      prompt: 'login',
      maxAge: 0,
      freshSignIn: true,
    });
  });

  it('passes a max_age of up to one day through', async () => {
    await call('?max_age=86400');
    expect(m.beginLogin.mock.calls[0]?.[0]).toMatchObject({ maxAge: 86_400 });
  });

  it.each(['-1', '1.5', 'abc', '0x10', '1e3', ' 0', '', '86401', '9999999'])(
    'drops max_age=%s',
    async (raw) => {
      await call(`?max_age=${encodeURIComponent(raw)}`);
      expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('maxAge');
    },
  );

  it('falls back to / for an unsafe returnTo', async () => {
    await call('?returnTo=' + encodeURIComponent('https://evil.example/steal'));
    expect(m.safeReturnTo).toHaveBeenCalledWith('https://evil.example/steal');
    expect(m.beginLogin).toHaveBeenCalledWith(expect.objectContaining({ returnTo: '/' }));
  });

  it('keeps a safe returnTo', async () => {
    await call('?returnTo=' + encodeURIComponent('/orders?id=1'));
    expect(m.beginLogin).toHaveBeenCalledWith(
      expect.objectContaining({ returnTo: '/orders?id=1' }),
    );
  });

  it('falls back to select_account for a prompt that is not on the allow-list', async () => {
    await call('?prompt=create');
    expect(m.beginLogin.mock.calls[0]?.[0]).toMatchObject({ prompt: 'select_account' });
  });

  it.each(['login', 'none', 'consent', 'select_account'])(
    'passes prompt=%s through',
    async (prompt) => {
      await call(`?prompt=${prompt}`);
      expect(m.beginLogin.mock.calls[0]?.[0]).toMatchObject({ prompt });
    },
  );

  it('passes a normal login_hint through', async () => {
    await call('?login_hint=' + encodeURIComponent('kuu@example.com'));
    expect(m.beginLogin.mock.calls[0]?.[0]).toMatchObject({ loginHint: 'kuu@example.com' });
  });

  // ZITADEL resolves a login_hint itself, so a default select_account would only get in the way.
  it('sends no default prompt when the link carries a login_hint', async () => {
    await call('?login_hint=' + encodeURIComponent('kuu@example.com'));
    expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('prompt');
  });

  it('drops an empty, overlong or control-character login_hint', async () => {
    for (const hint of ['', 'a'.repeat(201), 'a\nb', 'a\u0000b']) {
      m.beginLogin.mockClear();
      await call('?login_hint=' + encodeURIComponent(hint));
      expect(m.beginLogin.mock.calls[0]?.[0]).not.toHaveProperty('loginHint');
    }
  });

  it('accepts a login_hint of exactly 200 characters', async () => {
    const hint = 'a'.repeat(200);
    await call('?login_hint=' + hint);
    expect(m.beginLogin.mock.calls[0]?.[0]).toMatchObject({ loginHint: hint });
  });

  // CR-03: each login stores OIDC state in Valkey, which runs noeviction. Unlimited logins fill
  // it and then every session write fails.
  describe('rate limit', () => {
    // Fake only Date, so the window cannot tick to 59 s left.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const from = (ip: string) =>
      loginGET(
        new Request(`${ORIGIN}/auth/login`, { headers: { 'x-forwarded-for': `10.0.0.2, ${ip}` } }),
      );

    it('answers the 21st login from one IP in a minute with 429 and Retry-After, before any OIDC state or cookie', async () => {
      for (let i = 0; i < 20; i++) expect((await from('203.0.113.7')).status).toBe(303);
      m.beginLogin.mockClear();
      m.cookieSet.mockClear();

      const res = await from('203.0.113.7');

      expect(res.status).toBe(429);
      expect(res.headers.get('retry-after')).toBe('60');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(m.beginLogin).not.toHaveBeenCalled();
      expect(cookiesWritten()).toEqual([]);
    });

    it('still lets another IP sign in', async () => {
      for (let i = 0; i < 21; i++) await from('203.0.113.7');
      expect((await from('198.51.100.1')).status).toBe(303);
    });
  });
});

describe('GET /auth/callback', () => {
  const call = (qs: string) => callbackGET(new Request(`http://0.0.0.0:3000/auth/callback${qs}`));

  const tokens = {
    accessToken: ACCESS,
    refreshToken: REFRESH,
    idToken: ID_TOKEN,
    accessExp: 1_900_000_000,
  };

  it('passes the client address and browser to the new session', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-1', returnTo: '/' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-1');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    await callbackGET(
      new Request('http://0.0.0.0:3000/auth/callback?code=c&state=s', {
        headers: { 'x-forwarded-for': '203.0.113.9', 'user-agent': 'Mozilla/5.0 test' },
      }),
    );

    expect(m.createSession.mock.calls[0]?.[1]).toEqual({
      ip: '203.0.113.9',
      userAgent: 'Mozilla/5.0 test',
    });
  });

  it('builds the session from /v1/me plus tokens, sets the cookie and redirects with 303', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-1', returnTo: '/orders' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-1');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(m.getMe).toHaveBeenCalledWith({ accessToken: ACCESS });
    expect(m.createSession).toHaveBeenCalledWith(
      {
        sub: 'user-1',
        orgId: 'org-1',
        orgKind: 'customer',
        partyId: PARTY_ID,
        roles: [],
        ...tokens,
      },
      { ip: null, userAgent: null },
    );
    expect(m.setSessionCookie).toHaveBeenCalledWith('sid-1');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://portal.localhost/orders');
  });

  it('stores the validated login diagnostics binding when diag mode is enabled', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-1', returnTo: '/orders' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    const binding = {
      tenantId: '11111111-1111-4111-8111-111111111111',
      organizationId: 'org-1',
      userId: '33333333-3333-4333-8333-333333333333',
      optIn: true,
      expiresAtMs: 1_900_000_000_000,
    };
    m.readLoginDiagBinding.mockResolvedValue(binding);
    m.createSession.mockResolvedValue('sid-1');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    await call('?code=c&state=s');

    expect(m.readLoginDiagBinding).toHaveBeenCalledWith(
      ACCESS,
      { sub: 'user-1', orgKind: 'customer', partyId: PARTY_ID },
      CUSTOMER_ME,
    );
    expect(m.createSession.mock.calls[0]?.[0]).toMatchObject({ diagBinding: binding });
  });

  it('records the new session and keeps the browser sign-in details in the log', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-1', returnTo: '/orders' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-1');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    await callbackGET(
      new Request('http://0.0.0.0:3000/auth/callback?code=c&state=s', {
        headers: { 'x-forwarded-for': '203.0.113.9', 'user-agent': 'Mozilla/5.0 test' },
      }),
    );

    expect(m.sessionRef).toHaveBeenCalledWith('sid-1');
    expect(m.recordSignIn).toHaveBeenCalledOnce();
    expect(m.recordSignIn).toHaveBeenCalledWith(
      { accessToken: ACCESS },
      {
        app: 'portal',
        sessionRef: 'd'.repeat(64),
        ip: '203.0.113.9',
        userAgent: 'Mozilla/5.0 test',
      },
    );
  });

  it('still signs in and sets the session cookie when recording the sign-in fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-1', returnTo: '/orders' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-1');
    m.recordSignIn.mockRejectedValue(new ApiError(503, 'private service details'));
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://portal.localhost/orders');
    expect(m.setSessionCookie).toHaveBeenCalledWith('sid-1');
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toEqual({
      event: 'auth.sign_in_log_failed',
      status: 503,
    });
  });

  it('marks the browser as signed in for 30 days, so later logins ask for the password', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-1', returnTo: '/' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-1');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    await call('?code=c&state=s');

    expect(m.cookieSet).toHaveBeenCalledWith(SIGNED_IN_COOKIE, '1', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 2_592_000,
    });
  });

  it('sets no signed-in marker when ZITADEL did not complete the login', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    m.completeLogin.mockRejectedValue(new Error('invalid_grant'));
    await call('?code=c&state=s');
    expect(signedInWrites()).toEqual([]);
  });

  it('deletes the session record this browser already held before it creates the new one', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-2', returnTo: '/' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-2');
    requestCookies.set(LOGIN_COOKIE, BINDING);
    requestCookies.set(SESSION_COOKIE, SESSION_ID);

    await call('?code=c&state=s');

    expect(m.destroySession).toHaveBeenCalledWith(SESSION_ID);
    expect(m.destroySession.mock.invocationCallOrder[0]).toBeLessThan(
      m.createSession.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('deletes the previous record even when this sign-in is turned away (staff on the portal)', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-2', returnTo: '/' });
    m.getMe.mockResolvedValue({ ...CUSTOMER_ME, orgKind: 'staff', partyId: null });
    requestCookies.set(LOGIN_COOKIE, BINDING);
    requestCookies.set(SESSION_COOKIE, SESSION_ID);

    const res = await call('?code=c&state=s');

    expect(res.headers.get('location')).toBe('https://portal.localhost/use-workspace');
    expect(m.createSession).not.toHaveBeenCalled();
    expect(m.destroySession).toHaveBeenCalledWith(SESSION_ID);
  });

  it('does not delete anything when the browser held no session, and keeps the old one when sign-in fails', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-2', returnTo: '/' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-2');
    requestCookies.set(LOGIN_COOKIE, BINDING);
    await call('?code=c&state=s');
    expect(m.destroySession).not.toHaveBeenCalled();

    m.completeLogin.mockRejectedValue(new Error('bad code'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    requestCookies.set(LOGIN_COOKIE, BINDING);
    requestCookies.set(SESSION_COOKIE, SESSION_ID);
    await call('?code=c&state=s');
    expect(m.destroySession).not.toHaveBeenCalled();
  });

  it('still signs in when the old record cannot be deleted, and logs only the error name', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-2', returnTo: '/' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-2');
    m.destroySession.mockRejectedValue(
      Object.assign(new Error(`del ws:sess:secret-key ${ACCESS}`), { name: 'ReplyError' }),
    );
    requestCookies.set(LOGIN_COOKIE, BINDING);
    requestCookies.set(SESSION_COOKIE, SESSION_ID);

    const res = await call('?code=c&state=s');

    expect(m.setSessionCookie).toHaveBeenCalledWith('sid-2');
    expect(res.status).toBe(303);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('ReplyError');
    expect(logged).not.toContain('secret-key');
    expect(logged).not.toContain(ACCESS);
  });

  it('clears the signed-out marker once the person has signed in again', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'user-1', returnTo: '/' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid-1');
    requestCookies.set(LOGIN_COOKIE, BINDING);
    requestCookies.set(SIGNED_OUT_COOKIE, '1');

    await call('?code=c&state=s');

    expect(m.cookieSet).toHaveBeenCalledWith(SIGNED_OUT_COOKIE, '', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 0,
    });
  });

  it('keeps the signed-out marker when the login fails', async () => {
    requestCookies.set(SIGNED_OUT_COOKIE, '1');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    m.completeLogin.mockRejectedValue(new Error('bad code'));
    await call('?code=c&state=s');
    expect(signedOutWrites()).toEqual([]);
  });

  it('hands completeLogin the registered redirect URI with only the query of the request', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'u', returnTo: '/' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    await call('?code=c&state=s');

    const url = m.completeLogin.mock.calls[0]?.[0] as URL;
    expect(url.origin + url.pathname).toBe('https://portal.localhost/auth/callback');
    expect(url.search).toBe('?code=c&state=s');
    expect(m.completeLogin.mock.calls[0]?.[1]).toBe(BINDING);
  });

  it('passes the login cookie to completeLogin, signs in and clears the cookie', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'u', returnTo: '/orders' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(m.completeLogin).toHaveBeenCalledWith(expect.any(URL), BINDING);
    expect(m.setSessionCookie).toHaveBeenCalledWith('sid');
    expect(m.cookieSet).toHaveBeenCalledWith(LOGIN_COOKIE, '', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 0,
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://portal.localhost/orders');
  });

  it('without the login cookie: restarts sign-in once, no code exchange, no session cookie, login cookie cleared', async () => {
    // Same contract as the real completeLogin: no binding, no token exchange, it throws.
    m.completeLogin.mockImplementation((_url: URL, binding: string | undefined) =>
      binding === BINDING
        ? Promise.resolve({ tokens, sub: 'attacker', returnTo: '/' })
        : Promise.reject(new LoginBindingError()),
    );
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid');

    const res = await call('?code=attacker-code&state=attacker-state');

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://portal.localhost/auth/login');
    expect(m.cookieSet).toHaveBeenCalledWith('__Host-bos_portal_login_recovery', '1', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 600,
    });
    expect(m.completeLogin).toHaveBeenCalledWith(expect.any(URL), undefined);
    expect(m.createSession).not.toHaveBeenCalled();
    expect(cookiesWritten()).not.toContain('__Host-bos_portal_session');
    expect(m.cookieSet).toHaveBeenCalledWith(LOGIN_COOKIE, '', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 0,
    });
  });

  it('without the login cookie: logs auth.callback_unbound with a correlation id only', async () => {
    m.completeLogin.mockRejectedValue(new LoginBindingError());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await call('?code=attacker-code&state=attacker-state');

    const events = warn.mock.calls.map(
      ([line]) => JSON.parse(String(line)) as Record<string, unknown>,
    );
    const unbound = events.filter((e) => e['event'] === 'auth.callback_unbound');
    expect(unbound).toHaveLength(1);
    expect(Object.keys(unbound[0] ?? {}).sort()).toEqual(['correlationId', 'event']);
  });

  it('redirects an IdP error to idp_error without touching the token exchange', async () => {
    const res = await call('?error=access_denied&error_description=nope');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://portal.localhost/auth/error?code=idp_error');
    expect(m.completeLogin).not.toHaveBeenCalled();
    expect(m.setSessionCookie).not.toHaveBeenCalled();
    expect(m.cookieSet).toHaveBeenCalledWith(LOGIN_COOKIE, '', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 0,
    });
  });

  it('redirects to callback_failed and logs only a correlation id, never a token', async () => {
    const spies = [
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    ];
    // The failure happens after the code exchange, so the error text and the session input
    // both carry real token values: the worst case for a leak.
    m.completeLogin.mockResolvedValue({ tokens, sub: 'u', returnTo: '/' });
    m.getMe.mockRejectedValue(
      new Error(`api failed for Bearer ${ACCESS} refresh=${REFRESH} id=${ID_TOKEN} code=abc`),
    );

    const res = await call('?code=abc&state=s');

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(
      'https://portal.localhost/auth/error?code=callback_failed',
    );
    expect(m.createSession).not.toHaveBeenCalled();
    expect(m.setSessionCookie).not.toHaveBeenCalled();
    expect(m.cookieSet).toHaveBeenCalledWith(LOGIN_COOKIE, '', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 0,
    });

    const logged = spies.flatMap((s) => s.mock.calls).map((args) => JSON.stringify(args));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/correlationId/);
    for (const secret of [ACCESS, REFRESH, ID_TOKEN, 'code=abc']) {
      expect(logged.join('\n')).not.toContain(secret);
    }
  });

  // CR-02: the API refuses staff without a project role with 403. That is not a broken login,
  // so it lands on /no-access (which renders without a session) instead of callback_failed.
  it('sends a 403 from /v1/me to /no-access, with no session and the login cookie cleared', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'u', returnTo: '/orders' });
    m.getMe.mockRejectedValue(new ApiError(403, 'GET /v1/me failed with 403'));
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://portal.localhost/no-access');
    expect(m.createSession).not.toHaveBeenCalled();
    expect(cookiesWritten()).not.toContain('__Host-bos_portal_session');
    // ZITADEL did sign this browser in, so its next login must ask for the password too.
    expect(signedInWrites()).toEqual([['1', 2_592_000]]);
    expect(m.cookieSet).toHaveBeenCalledWith(LOGIN_COOKIE, '', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 0,
    });
  });

  it('lands a customer on / when returnTo is /', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'u', returnTo: '/' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(m.createSession).toHaveBeenCalledWith(expect.objectContaining({ orgKind: 'customer' }), {
      ip: null,
      userAgent: null,
    });
    expect(res.headers.get('location')).toBe('https://portal.localhost/');
  });

  it('keeps ?profile=security on a customer returnTo, so the profile dialog reopens after step-up', async () => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'u', returnTo: '/invoices?profile=security' });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    m.createSession.mockResolvedValue('sid');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.headers.get('location')).toBe('https://portal.localhost/invoices?profile=security');
  });

  // P4: a vendor user whose IdP org maps to a party gets a vendor session and the vendor screens.
  // A returnTo outside /vendor (the customer landing page, or a look-alike prefix) is dropped.
  it.each([
    ['/', '/vendor'],
    ['/quotations', '/vendor'],
    ['/vendorx', '/vendor'],
    ['/vendor-evil/x', '/vendor'],
    ['/vendor', '/vendor'],
    ['/vendor/bills?x=1', '/vendor/bills?x=1'],
    ['/vendor?tab=po', '/vendor?tab=po'],
    // Back from the profile dialog's step-up: the dialog reopens on its security section.
    ['/vendor?profile=security', '/vendor?profile=security'],
    ['/vendor/bills?profile=security', '/vendor/bills?profile=security'],
  ])('signs a vendor in with a vendor session; returnTo %s lands on %s', async (returnTo, page) => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'vendor-user', returnTo });
    m.getMe.mockResolvedValue({ ...CUSTOMER_ME, orgKind: 'vendor', roles: ['vendor_admin'] });
    m.createSession.mockResolvedValue('sid-v');
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(m.createSession).toHaveBeenCalledWith(
      {
        sub: 'vendor-user',
        orgId: 'org-1',
        orgKind: 'vendor',
        partyId: PARTY_ID,
        roles: ['vendor_admin'],
        ...tokens,
      },
      { ip: null, userAgent: null },
    );
    expect(m.setSessionCookie).toHaveBeenCalledWith('sid-v');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`https://portal.localhost${page}`);
  });

  // Only customer and vendor users with a party may hold a portal session. Everyone else signed
  // in fine at ZITADEL, so they get a page that says where to go, never a session.
  it.each([
    [
      'a staff principal',
      { orgKind: 'staff', partyId: null, roles: ['founder'] },
      '/use-workspace',
    ],
    ['a staff principal even with a party', { orgKind: 'staff' }, '/use-workspace'],
    ['a vendor with no party', { orgKind: 'vendor', partyId: null }, '/no-access'],
    ['a customer with no party', { partyId: null }, '/no-access'],
  ])('turns away %s: 303 to its page, no session, login cookie cleared', async (_l, me, page) => {
    m.completeLogin.mockResolvedValue({ tokens, sub: 'u', returnTo: '/quotations' });
    m.getMe.mockResolvedValue({ ...CUSTOMER_ME, ...me });
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`https://portal.localhost${page}`);
    expect(m.createSession).not.toHaveBeenCalled();
    expect(cookiesWritten()).not.toContain('__Host-bos_portal_session');
    expect(m.cookieSet).toHaveBeenCalledWith(LOGIN_COOKIE, '', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 0,
    });
  });

  it('logs a refused stale sign-in as its own event, then fails closed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    m.completeLogin.mockRejectedValue(new StaleSignInError());
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.headers.get('location')).toBe(
      'https://portal.localhost/auth/error?code=callback_failed',
    );
    expect(m.createSession).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
      event: 'auth.stale_sign_in',
    });
  });

  // Lead ruling on X-C06 Q1: a skipped password check is only for a caller /v1/me also refuses.
  it('a skipped password check still lands a refused caller on /no-access', async () => {
    m.completeLogin.mockResolvedValue({
      tokens,
      sub: 'u',
      returnTo: '/orders',
      passwordCheckSkipped: true,
    });
    m.getMe.mockRejectedValue(new ApiError(403, 'GET /v1/me failed with 403'));
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.headers.get('location')).toBe('https://portal.localhost/no-access');
    expect(m.createSession).not.toHaveBeenCalled();
  });

  it('a skipped password check followed by a granted /v1/me never makes a session', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    m.completeLogin.mockResolvedValue({
      tokens,
      sub: 'u',
      returnTo: '/orders',
      passwordCheckSkipped: true,
    });
    m.getMe.mockResolvedValue(CUSTOMER_ME);
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.headers.get('location')).toBe(
      'https://portal.localhost/auth/error?code=callback_failed',
    );
    expect(m.createSession).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
      event: 'auth.password_check_skip_mismatch',
    });
  });

  it('an idle sign-in goes back to the password page', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    m.completeLogin.mockRejectedValue(
      new IdleSignInError('/auth/login?prompt=login&returnTo=%2Forders'),
    );
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(
      'https://portal.localhost/auth/login?prompt=login&returnTo=%2Forders',
    );
    expect(m.createSession).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
      event: 'auth.idle_sign_in',
    });
    expect(error).not.toHaveBeenCalled();
  });

  it('a rejected sign-in ends on the error page', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.completeLogin.mockRejectedValue(new SignInRejectedError('session_user_mismatch'));
    requestCookies.set(LOGIN_COOKIE, BINDING);

    const res = await call('?code=c&state=s');

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(
      'https://portal.localhost/auth/error?code=callback_failed',
    );
    expect(m.createSession).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
      event: 'auth.sign_in_rejected',
      reason: 'session_user_mismatch',
    });
  });

  it('also fails closed when the state is missing or already used', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    m.completeLogin.mockRejectedValue(new Error('state not found'));
    const res = await call('?code=c&state=used');
    expect(res.headers.get('location')).toBe(
      'https://portal.localhost/auth/error?code=callback_failed',
    );
  });
  it('answers 503 when the login store cannot say what became of a used state, before any session fallback', async () => {
    m.completeLogin.mockRejectedValue(new LoginStateExpiredError());
    m.awaitLoginOutcome.mockRejectedValue(new LoginRetryLaterError());
    const res = await callbackGET(
      new Request('http://0.0.0.0:3000/auth/callback?code=c&state=used'),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(m.getSession).not.toHaveBeenCalled();
    expect(m.cookieSet.mock.calls.map((c) => String(c[0]))).not.toContain(
      '__Host-bos_portal_login_recovery',
    );
  });

  it('answers 503 when the claim cannot reach the login store, not the callback error', async () => {
    m.completeLogin.mockRejectedValue(new LoginRetryLaterError());
    const res = await callbackGET(new Request('http://0.0.0.0:3000/auth/callback?code=c&state=s'));
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('1');
  });

  it('answers 503 for an already used state while the session store cannot say, keeping the recovery attempt', async () => {
    const { SessionUnavailableError } = await import('@/lib/session-unavailable');
    m.completeLogin.mockRejectedValue(new LoginStateExpiredError());
    m.getSession.mockRejectedValue(new SessionUnavailableError());
    const res = await callbackGET(
      new Request('http://0.0.0.0:3000/auth/callback?code=c&state=used'),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('1');
    expect(m.cookieSet.mock.calls.map((c) => String(c[0]))).not.toContain(
      '__Host-bos_portal_login_recovery',
    );
  });
});

describe('/auth/logout', () => {
  const post = (headers: Record<string, string> = {}) =>
    logoutPOST(new Request(`${ORIGIN}/auth/logout`, { method: 'POST', headers }));

  const END_SESSION = 'https://idp.example/oidc/v1/end_session?x=1';

  it('GET shows a confirm form and changes no state', async () => {
    const res = logoutGET();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<form method="post" action="/auth/logout">');
    expect(m.destroySession).not.toHaveBeenCalled();
    expect(m.clearSessionCookie).not.toHaveBeenCalled();
  });

  it('refuses a POST without an Origin header with 403 and changes nothing', async () => {
    requestCookies.set(SESSION_COOKIE, SESSION_ID);
    const res = await post();
    expect(res.status).toBe(403);
    expect(m.destroySession).not.toHaveBeenCalled();
    expect(m.clearSessionCookie).not.toHaveBeenCalled();
  });

  it('refuses a POST from another origin with 403 and changes nothing', async () => {
    requestCookies.set(SESSION_COOKIE, SESSION_ID);
    const res = await post({ origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(m.destroySession).not.toHaveBeenCalled();
    expect(m.clearSessionCookie).not.toHaveBeenCalled();
  });

  it('L1 sign-out redirects ask the browser to clear caches and storage, not cookies', async () => {
    m.endSessionUrl.mockResolvedValue(new URL(END_SESSION));

    requestCookies.set(SESSION_COOKIE, SESSION_ID);
    m.peekSession.mockResolvedValue({ idToken: ID_TOKEN });
    const withHint = await post({ origin: ORIGIN });
    expect(withHint.headers.get('clear-site-data')).toBe('"cache", "storage"');

    m.peekSession.mockResolvedValue(null);
    const noSession = await post({ origin: ORIGIN });
    expect(noSession.headers.get('clear-site-data')).toBe('"cache", "storage"');
  });

  it('L2 a refused sign-out and the confirm page clear nothing', async () => {
    const refused = await post();
    expect(refused.status).toBe(403);
    expect(refused.headers.get('clear-site-data')).toBeNull();
    expect(logoutGET().headers.get('clear-site-data')).toBeNull();
  });

  // Without id_token_hint ZITADEL's end_session does not end the user's ZITADEL session, so the
  // next visit signs straight back in. The token is read before the record is destroyed.
  it('destroys the session, clears the cookie and redirects to end_session with the id token hint', async () => {
    requestCookies.set(SESSION_COOKIE, SESSION_ID);
    m.peekSession.mockResolvedValue({ idToken: ID_TOKEN });
    m.endSessionUrl.mockResolvedValue(new URL(END_SESSION));

    const res = await post({ origin: ORIGIN });

    expect(m.peekSession).toHaveBeenCalledWith(SESSION_ID);
    expect(m.peekSession.mock.invocationCallOrder[0]).toBeLessThan(
      m.destroySession.mock.invocationCallOrder[0] ?? 0,
    );
    expect(m.getSession).not.toHaveBeenCalled();
    expect(m.destroySession).toHaveBeenCalledWith(SESSION_ID);
    expect(m.clearSessionCookie).toHaveBeenCalledTimes(1);
    expect(m.endSessionUrl).toHaveBeenCalledTimes(1);
    expect(m.endSessionUrl.mock.calls[0]).toEqual([{ idTokenHint: ID_TOKEN }]);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(END_SESSION);
    // ZITADEL ends its session on the hint, so the next login may use its account chooser as usual.
    expect(signedOutWrites()).toEqual([]);
    // The signed-in marker stays: it is what makes the next login ask for the password.
    expect(signedInWrites()).toEqual([]);
  });

  // CR-06: getSession is null when the record idled out or Valkey is down. The ZITADEL session
  // must still end, or the next visit signs the user straight back in.
  it('with a cookie but no live session: destroys by cookie id, clears it and ends the IdP session without a hint', async () => {
    requestCookies.set(SESSION_COOKIE, SESSION_ID);
    m.peekSession.mockResolvedValue(null);
    m.endSessionUrl.mockResolvedValue(new URL(END_SESSION));

    const res = await post({ origin: ORIGIN });

    expect(m.endSessionUrl.mock.calls[0]).toEqual([{}]);
    expect(m.destroySession).toHaveBeenCalledWith(SESSION_ID);
    expect(m.clearSessionCookie).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(END_SESSION);
    // R2-001: without the hint ZITADEL keeps its session, so the next login must ask for the credentials.
    expect(m.cookieSet).toHaveBeenCalledWith(SIGNED_OUT_COOKIE, '1', {
      ...LOGIN_COOKIE_ATTRS,
      maxAge: 2_592_000,
    });
  });

  it('without any session record at all (idle expiry), sign-out still sets the marker so the next login asks for credentials', async () => {
    m.endSessionUrl.mockResolvedValue(new URL(END_SESSION));
    await post({ origin: ORIGIN });
    expect(signedOutWrites()).toEqual([['1', 2_592_000]]);
  });

  it('without any cookie: clears the cookie and still ends the IdP session', async () => {
    m.endSessionUrl.mockResolvedValue(new URL(END_SESSION));

    const res = await post({ origin: ORIGIN });

    expect(m.peekSession).not.toHaveBeenCalled();
    expect(m.endSessionUrl.mock.calls[0]).toEqual([{}]);
    expect(m.destroySession).not.toHaveBeenCalled();
    expect(m.clearSessionCookie).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(END_SESSION);
  });

  it('when Valkey is down: still clears the cookie, ends the IdP session and logs no id or token', async () => {
    const spies = [
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    ];
    requestCookies.set(SESSION_COOKIE, SESSION_ID);
    // ioredis puts the command arguments in the error: the key and the stored record.
    const replyError = new Error(`ERR del bos:session:${SESSION_ID} {"idToken":"${ID_TOKEN}"}`);
    replyError.name = 'ReplyError';
    m.peekSession.mockRejectedValue(replyError);
    m.destroySession.mockRejectedValue(replyError);
    m.endSessionUrl.mockResolvedValue(new URL(END_SESSION));

    const res = await post({ origin: ORIGIN });

    // A failed read must not skip the destroy, and no hint is sent without a record.
    expect(m.endSessionUrl.mock.calls[0]).toEqual([{}]);
    expect(m.destroySession).toHaveBeenCalledWith(SESSION_ID);
    expect(m.clearSessionCookie).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(END_SESSION);

    const logged = spies.flatMap((s) => s.mock.calls).map((args) => JSON.stringify(args));
    expect(logged.join('\n')).toContain('ReplyError');
    for (const secret of [SESSION_ID, ID_TOKEN]) {
      expect(logged.join('\n')).not.toContain(secret);
    }
  });

  it('goes home when ZITADEL discovery fails, after the local session is already gone', async () => {
    requestCookies.set(SESSION_COOKIE, SESSION_ID);
    m.peekSession.mockResolvedValue({ idToken: ID_TOKEN });
    m.endSessionUrl.mockRejectedValue(new Error('discovery down'));
    const res = await post({ origin: ORIGIN });
    expect(m.destroySession).toHaveBeenCalledWith(SESSION_ID);
    expect(m.clearSessionCookie).toHaveBeenCalledTimes(1);
    expect(res.headers.get('location')).toBe('https://portal.localhost/');
    // The IdP session was never asked to end, so the next login must ask for the credentials.
    expect(signedOutWrites()).toEqual([['1', 2_592_000]]);
  });
});

describe('GET /healthz', () => {
  it('returns { ok: true } and touches no lib', async () => {
    const res = healthzGET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    for (const fn of Object.values(m)) expect(fn).not.toHaveBeenCalled();
  });
});
