import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

import type { SignInCheck } from '@bos/contracts';
import type { Redis } from 'ioredis';
import * as client from 'openid-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loginCookieAad, openLoginCookie, sealLoginCookie } from './login-cookie';
import {
  createOidcClient,
  IdleSignInError,
  LoginBindingError,
  LoginRetryLaterError,
  LoginStateExpiredError,
  OIDC_SCOPES,
  SignInRejectedError,
  StaleSignInError,
} from './oidc-client';
import type { Keyring } from './session-crypto';
import type { BffEnv } from './session-store';

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const checkSignIn =
  vi.fn<(accessToken: string, idToken: string, notBefore: number) => Promise<SignInCheck>>();
// Keep the real URL builders and PKCE helpers; stub only what talks to the network.
vi.mock('openid-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('openid-client')>();
  return {
    ...actual,
    discovery: vi.fn(),
    authorizationCodeGrant: vi.fn(),
    refreshTokenGrant: vi.fn(),
  };
});

// See session.test.ts: ioredis-mock types are not reachable from this package.
const RedisMock = createRequire(import.meta.url)('ioredis-mock') as new () => Redis;

const ENV = {
  OIDC_ISSUER: 'https://auth.test',
  OIDC_CLIENT_ID: 'client-123',
  OIDC_CLIENT_SECRET: 'client-secret-7Hq2',
  OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
  OIDC_AUDIENCE: 'proj-42',
  PORTAL_PUBLIC_URL: 'https://app.test',
  API_INTERNAL_URL: 'http://api:3001',
  VALKEY_URL: 'redis://valkey.test:6379',
  SESSION_ENC_KEY: Buffer.alloc(32, 3).toString('base64'),
};

const T0 = Date.UTC(2026, 10, 8, 12, 0, 0);

/** A real Configuration, so buildAuthorizationUrl and buildEndSessionUrl run for real. */
const config = new client.Configuration(
  {
    issuer: 'https://auth.test',
    authorization_endpoint: 'https://auth.test/oauth/v2/authorize',
    token_endpoint: 'https://auth.test/oauth/v2/token',
    end_session_endpoint: 'https://auth.test/oidc/v1/end_session',
    jwks_uri: 'https://auth.test/oauth/v2/keys',
  },
  'client-123',
  undefined,
  client.None(),
);

type GrantResult = Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
type RefreshResult = Awaited<ReturnType<typeof client.refreshTokenGrant>>;

function grantResult<T extends GrantResult | RefreshResult = GrantResult>(fields: {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expiresIn?: number;
  sub?: string;
  /** Absent: a sign-in made now (when claims() is called). null: the ID token has no auth_time. */
  authTime?: number | null;
}): T {
  const { expiresIn, sub, authTime, ...body } = fields;
  const authTimeClaim = () =>
    authTime === undefined ? Math.floor(Date.now() / 1000) : (authTime ?? undefined);
  return {
    ...body,
    token_type: 'bearer',
    expiresIn: () => expiresIn,
    claims: () => {
      if (sub === undefined) return undefined;
      const authTimeNow = authTimeClaim();
      return { sub, ...(authTimeNow !== undefined && { auth_time: authTimeNow }) };
    },
  } as unknown as T;
}

/** The session client, which also holds the claim marker and outcome of each callback. */
let redis: Redis;

function currentEnv(): BffEnv {
  const claimsPerMin = process.env.BOS_LOGIN_CLAIMS_PER_MINUTE;
  return {
    OIDC_ISSUER: process.env.OIDC_ISSUER ?? ENV.OIDC_ISSUER,
    OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID ?? ENV.OIDC_CLIENT_ID,
    OIDC_CLIENT_SECRET: process.env.OIDC_CLIENT_SECRET ?? ENV.OIDC_CLIENT_SECRET,
    OIDC_REDIRECT_URI: process.env.OIDC_REDIRECT_URI ?? ENV.OIDC_REDIRECT_URI,
    OIDC_AUDIENCE: process.env.OIDC_AUDIENCE ?? ENV.OIDC_AUDIENCE,
    VALKEY_URL: process.env.VALKEY_URL ?? ENV.VALKEY_URL,
    SESSION_ENC_KEY: process.env.SESSION_ENC_KEY ?? ENV.SESSION_ENC_KEY,
    SESSION_ENC_KEY_ID: process.env.SESSION_ENC_KEY_ID ?? 'k1',
    BOS_LOGIN_CLAIMS_PER_MINUTE: claimsPerMin !== undefined ? Number(claimsPerMin) : undefined,
  };
}

const oidc = createOidcClient({
  app: 'portal',
  cookieName: (kind) => `__Host-bos_portal_${kind}`,
  env: currentEnv,
  redis: () => redis,
  postLogoutRedirectUri: () =>
    (process.env.PORTAL_PUBLIC_URL ?? ENV.PORTAL_PUBLIC_URL).replace(/\/+$/, '') + '/',
  devAccountSwitch: () => process.env.BOS_DEV_TOOLS === '1',
  checkSignIn: (accessToken, idToken, notBefore) => checkSignIn(accessToken, idToken, notBefore),
  apiError: () => ApiError,
});

const {
  __resetOidcForTests,
  awaitLoginOutcome,
  beginLogin,
  completeLogin,
  endSessionUrl,
  foreignIssuer,
  getOidcConfig,
  LOGIN_COOKIE,
  LOGIN_COOKIE_MAX_AGE,
  refreshTokens,
  SIGNED_IN_COOKIE,
  SIGNED_OUT_COOKIE,
  SIGNED_OUT_COOKIE_MAX_AGE,
  settleLogin,
} = oidc;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  __resetOidcForTests();
  redis = new RedisMock();
  await redis.flushall();
  vi.mocked(client.discovery).mockReset().mockResolvedValue(config);
  vi.mocked(client.authorizationCodeGrant).mockReset();
  vi.mocked(client.refreshTokenGrant).mockReset();
  checkSignIn.mockReset().mockResolvedValue({ result: 'fresh' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** The key ring the sign-in client seals the login cookie with, built from the test env as the store does. */
function ring(): Keyring {
  const env = currentEnv();
  return {
    currentId: env.SESSION_ENC_KEY_ID,
    keys: new Map([[env.SESSION_ENC_KEY_ID, Buffer.from(env.SESSION_ENC_KEY, 'base64')]]),
  };
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The pending sign-in for `state` in a login cookie value, or undefined. */
const pendingLogin = (binding: string, state: string) =>
  openLoginCookie(binding, 'pt:login', ring(), nowSeconds()).find((e) => e.state === state);

const callbackFor = (state: string) =>
  new URL(`https://app.test/auth/callback?code=abc&state=${state}`);

const sha256Hex = (v: string) => createHash('sha256').update(v).digest('hex');

describe('LOGIN_COOKIE', () => {
  it('is a __Host- cookie, so only this exact origin can set or read it', () => {
    expect(LOGIN_COOKIE).toBe('__Host-bos_portal_login');
  });

  it('lives exactly as long as the stored login state', () => {
    expect(LOGIN_COOKIE_MAX_AGE).toBe(600);
  });
});

describe('SIGNED_OUT_COOKIE', () => {
  it('is a __Host- cookie of its own, apart from the workspace marker', () => {
    expect(SIGNED_OUT_COOKIE).toBe('__Host-bos_portal_signed_out');
  });

  it('lives 30 days, longer than a ZITADEL browser session', () => {
    expect(SIGNED_OUT_COOKIE_MAX_AGE).toBe(2_592_000);
  });
});

describe('SIGNED_IN_COOKIE', () => {
  it('is a __Host- cookie of its own, apart from the workspace marker', () => {
    expect(SIGNED_IN_COOKIE).toBe('__Host-bos_portal_signed_in');
  });
});

describe('OIDC_SCOPES', () => {
  it('requests a refresh token, the project audience and the resource owner', () => {
    expect(OIDC_SCOPES).toBe(
      'openid profile email offline_access urn:zitadel:iam:org:project:id:{aud}:aud urn:zitadel:iam:user:resourceowner',
    );
  });
});

describe('getOidcConfig', () => {
  it('does not run discovery until first use', () => {
    expect(client.discovery).not.toHaveBeenCalled();
  });

  it('discovers once from the issuer as a confidential client and caches the result', async () => {
    const [a, b] = await Promise.all([getOidcConfig(), getOidcConfig()]);
    await getOidcConfig();
    expect(a).toBe(config);
    expect(b).toBe(config);
    expect(client.discovery).toHaveBeenCalledTimes(1);
    const [issuer, clientId, metadata, auth] = vi.mocked(client.discovery).mock.calls[0] ?? [];
    expect(issuer?.href).toBe('https://auth.test/');
    expect(clientId).toBe('client-123');
    expect(metadata).toBeUndefined();
    expect(typeof auth).toBe('function');
  });

  it('authenticates to the token endpoint with client secret basic and keeps the secret out of the body', async () => {
    await getOidcConfig();
    const auth = vi.mocked(client.discovery).mock.calls[0]?.[3];
    if (!auth) throw new Error('discovery got no client auth');
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'r1' });
    const headers = new Headers();
    auth(
      { issuer: 'https://auth.test', token_endpoint: 'https://auth.test/oauth/v2/token' },
      { client_id: 'client-123' },
      body,
      headers,
    );
    // RFC 6749 2.3.1: id and secret are form-encoded, joined by a colon, then base64.
    const [scheme, encoded] = (headers.get('authorization') ?? '').split(' ');
    expect(scheme).toBe('Basic');
    const [id, secret] = Buffer.from(encoded ?? '', 'base64')
      .toString()
      .split(':')
      .map(decodeURIComponent);
    expect([id, secret]).toEqual(['client-123', 'client-secret-7Hq2']);
    expect(body.has('client_secret')).toBe(false);
  });

  it('does not cache a failed discovery', async () => {
    vi.mocked(client.discovery).mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(getOidcConfig()).rejects.toThrow('ECONNREFUSED');
    await expect(getOidcConfig()).resolves.toBe(config);
    expect(client.discovery).toHaveBeenCalledTimes(2);
  });
});

describe('beginLogin', () => {
  it('builds a PKCE S256 authorization URL and stores the login state for 10 minutes', async () => {
    const { url, binding } = await beginLogin({
      loginHint: 'ada@bos.test',
      prompt: 'login',
      returnTo: '/orders',
    });
    expect(url.origin + url.pathname).toBe('https://auth.test/oauth/v2/authorize');

    const p = url.searchParams;
    expect(p.get('client_id')).toBe('client-123');
    expect(p.get('response_type')).toBe('code');
    expect(p.get('redirect_uri')).toBe('https://app.test/auth/callback');
    expect(p.get('scope')).toBe(
      'openid profile email offline_access urn:zitadel:iam:org:project:id:proj-42:aud urn:zitadel:iam:user:resourceowner',
    );
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('login_hint')).toBe('ada@bos.test');
    expect(p.get('prompt')).toBe('login');

    const state = p.get('state') ?? '';
    const pending = pendingLogin(binding, state);
    expect(pending).toBeDefined();
    expect(pending?.returnTo).toBe('/orders');
    expect(p.get('nonce')).toBe(pending?.nonce);
    expect(p.get('code_challenge')).toBe(
      await client.calculatePKCECodeChallenge(pending?.codeVerifier ?? ''),
    );
    // The verifier never leaves the server.
    expect(url.href).not.toContain(pending?.codeVerifier);
    expect((pending?.exp ?? 0) - nowSeconds()).toBe(600);
  });

  it('uses a fresh state, nonce and verifier per login', async () => {
    const { url: a } = await beginLogin({ returnTo: '/' });
    const { url: b } = await beginLogin({ returnTo: '/' });
    expect(a.searchParams.get('state')).not.toBe(b.searchParams.get('state'));
    expect(a.searchParams.get('nonce')).not.toBe(b.searchParams.get('nonce'));
    expect(a.searchParams.get('code_challenge')).not.toBe(b.searchParams.get('code_challenge'));
  });

  it('reuses a well-formed binding it is given and makes a fresh one for anything else', async () => {
    const first = await beginLogin({ returnTo: '/a' });
    const firstState = first.url.searchParams.get('state') ?? '';
    const reused = await beginLogin({ returnTo: '/b', binding: first.binding });
    const reusedState = reused.url.searchParams.get('state') ?? '';
    expect(pendingLogin(reused.binding, firstState)?.returnTo).toBe('/a');
    expect(pendingLogin(reused.binding, reusedState)?.returnTo).toBe('/b');

    // Well formed but not sealed by this server: only the new entry.
    const fresh = await beginLogin({ returnTo: '/c', binding: 'c'.repeat(43) });
    const freshState = fresh.url.searchParams.get('state') ?? '';
    expect(openLoginCookie(fresh.binding, 'pt:login', ring(), nowSeconds())).toEqual([
      expect.objectContaining({ state: freshState, returnTo: '/c' }),
    ]);
  });

  it('returns a fresh 32-byte browser binding and stores only its SHA-256', async () => {
    const a = await beginLogin({ returnTo: '/' });
    const b = await beginLogin({ returnTo: '/' });
    const stateA = a.url.searchParams.get('state') ?? '';
    const bindA = pendingLogin(a.binding, stateA)?.b ?? '';
    const bindB = pendingLogin(b.binding, b.url.searchParams.get('state') ?? '')?.b ?? '';
    expect(bindA).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes, base64url, no padding
    expect(Buffer.from(bindA, 'base64url')).toHaveLength(32);
    expect(bindA).not.toBe(bindB);
    // Neither the binding nor its hash goes to the IdP.
    expect(a.url.href).not.toContain(bindA);
    expect(a.url.href).not.toContain(sha256Hex(bindA));

    // Valkey sees only the hash, in the claim marker.
    vi.mocked(client.authorizationCodeGrant).mockReturnValue(
      new Promise<GrantResult>(() => undefined),
    );
    void completeLogin(callbackFor(stateA), a.binding);
    await vi.waitFor(async () => {
      expect(await redis.get(`pt:oidc:redeem:${stateA}`)).toContain(sha256Hex(bindA));
    });
    for (const key of await redis.keys('*')) {
      expect(await redis.get(key)).not.toContain(bindA);
    }
  });

  it('sends max_age for step-up (K7) and omits it by default', async () => {
    const { url } = await beginLogin({ returnTo: '/', prompt: 'login', maxAge: 0 });
    expect(url.searchParams.get('max_age')).toBe('0');
    const { url: plain } = await beginLogin({ returnTo: '/' });
    expect(plain.searchParams.has('max_age')).toBe(false);
  });

  it.each([-1, 1.5, Number.NaN, 86_401])('drops a max_age of %s', async (maxAge) => {
    const { url } = await beginLogin({ returnTo: '/', maxAge });
    expect(url.searchParams.has('max_age')).toBe(false);
  });

  it('sanitises returnTo again and drops unknown prompts and missing hints', async () => {
    const { url, binding } = await beginLogin({
      returnTo: '//evil.example',
      prompt: 'bogus' as 'login',
    });
    expect(url.searchParams.has('prompt')).toBe(false);
    expect(url.searchParams.has('login_hint')).toBe(false);
    expect(pendingLogin(binding, url.searchParams.get('state') ?? '')?.returnTo).toBe('/');
  });
});

describe('completeLogin', () => {
  async function startLogin(returnTo = '/orders') {
    const { url, binding } = await beginLogin({ returnTo });
    const state = url.searchParams.get('state') ?? '';
    const pending = pendingLogin(binding, state);
    return { state, pending, binding };
  }

  it('exchanges the code with the stored verifier, state and nonce', async () => {
    const { state, pending, binding } = await startLogin();
    vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
      grantResult({
        access_token: 'at',
        refresh_token: 'rt',
        id_token: 'idt',
        expiresIn: 300,
        sub: 'user-1',
      }),
    );

    const result = await completeLogin(
      new URL(`https://app.test/auth/callback?code=abc&state=${state}`),
      binding,
    );

    expect(result).toEqual({
      tokens: { accessToken: 'at', refreshToken: 'rt', idToken: 'idt', accessExp: T0 / 1000 + 300 },
      sub: 'user-1',
      returnTo: '/orders',
    });
    const [cfg, currentUrl, checks] = vi.mocked(client.authorizationCodeGrant).mock.calls[0] ?? [];
    expect(cfg).toBe(config);
    expect((currentUrl as URL).href).toBe(`https://app.test/auth/callback?code=abc&state=${state}`);
    expect(checks).toEqual({
      pkceCodeVerifier: pending?.codeVerifier,
      expectedState: state,
      expectedNonce: pending?.nonce,
      idTokenExpected: true,
    });
  });

  it('refuses a callback URL that is not OIDC_REDIRECT_URI, without consuming the state', async () => {
    const { state, binding } = await startLogin();
    for (const bad of [
      `http://0.0.0.0:3000/auth/callback?code=abc&state=${state}`,
      `https://evil.example/auth/callback?code=abc&state=${state}`,
      `https://app.test/auth/other?code=abc&state=${state}`,
    ]) {
      await expect(completeLogin(new URL(bad), binding)).rejects.toThrow(/OIDC_REDIRECT_URI/);
    }
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
    expect(await redis.exists(`pt:oidc:redeem:${state}`)).toBe(0);
    expect(pendingLogin(binding, state)).toBeDefined();
  });

  it('is single use: a replayed callback fails without a second code exchange', async () => {
    const { state, binding } = await startLogin();
    vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
      grantResult({ access_token: 'at', id_token: 'idt', expiresIn: 300, sub: 'u' }),
    );
    const callback = new URL(`https://app.test/auth/callback?code=abc&state=${state}`);

    await completeLogin(callback, binding);
    expect(await redis.exists(`pt:oidc:redeem:${state}`)).toBe(1);
    await expect(completeLogin(callback, binding)).rejects.toThrow(/already used/);
    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
  });

  it('consumes the state even when the code exchange fails', async () => {
    const { state, binding } = await startLogin();
    vi.mocked(client.authorizationCodeGrant).mockRejectedValue(new Error('invalid_grant'));
    const callback = new URL(`https://app.test/auth/callback?code=abc&state=${state}`);
    await expect(completeLogin(callback, binding)).rejects.toThrow('invalid_grant');
    await expect(completeLogin(callback, binding)).rejects.toThrow(/already used/);
  });

  // CR-01: without the binding, anyone could send a victim their own callback link and sign
  // the victim into the attacker's account (login CSRF). PKCE does not bind the browser.
  it('refuses a callback without the login cookie, before any token request, and writes nothing', async () => {
    const { state, binding } = await startLogin();
    const callback = new URL(`https://app.test/auth/callback?code=abc&state=${state}`);

    const err = await completeLogin(callback, undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoginBindingError);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
    expect(await redis.keys('*')).toEqual([]);
    // Nothing was claimed, so the browser that holds the cookie can still finish its sign-in.
    vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
      grantResult({ access_token: 'at', id_token: 'idt', expiresIn: 300, sub: 'u' }),
    );
    await expect(completeLogin(callback, binding)).resolves.toMatchObject({ sub: 'u' });
    vi.mocked(client.authorizationCodeGrant).mockClear();

    const other = await startLogin();
    await expect(
      completeLogin(new URL(`https://app.test/auth/callback?code=abc&state=${other.state}`), ''),
    ).rejects.toBeInstanceOf(LoginBindingError);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('refuses a callback whose login cookie belongs to another login, before any token request', async () => {
    const victim = await startLogin();
    // Wrong lengths too: comparing raw input with timingSafeEqual would throw, not refuse.
    for (const wrong of [victim.binding, 'x'.repeat(43), 'short', 'y'.repeat(500)]) {
      const { state } = await startLogin();
      const err = await completeLogin(
        new URL(`https://app.test/auth/callback?code=abc&state=${state}`),
        wrong,
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LoginBindingError);
      expect(await redis.exists(`pt:oidc:redeem:${state}`)).toBe(0);
    }
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('completes when the login cookie matches the one set at /auth/login', async () => {
    const { state, binding } = await startLogin();
    vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
      grantResult({ access_token: 'at', id_token: 'idt', expiresIn: 300, sub: 'u' }),
    );
    await expect(
      completeLogin(new URL(`https://app.test/auth/callback?code=abc&state=${state}`), binding),
    ).resolves.toMatchObject({ sub: 'u' });
    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
  });

  it('rejects an unknown state', async () => {
    await expect(
      completeLogin(
        new URL(`https://app.test/auth/callback?code=abc&state=${'x'.repeat(43)}`),
        (await beginLogin({ returnTo: '/' })).binding,
      ),
    ).rejects.toBeInstanceOf(LoginBindingError);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('rejects a missing or malformed state before touching Redis', async () => {
    const claim = vi.spyOn(redis, 'eval');
    await expect(
      completeLogin(new URL('https://app.test/auth/callback?code=abc'), 'b'),
    ).rejects.toThrow(/state/);
    await expect(
      completeLogin(new URL('https://app.test/auth/callback?code=abc&state=a:b*'), 'b'),
    ).rejects.toThrow(/state/);
    expect(claim).not.toHaveBeenCalled();
  });

  it('fails closed without an ID token subject or a token expiry', async () => {
    let { state, binding } = await startLogin();
    vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce(
      grantResult({ access_token: 'at', expiresIn: 300 }),
    );
    await expect(
      completeLogin(new URL(`https://app.test/auth/callback?code=a&state=${state}`), binding),
    ).rejects.toThrow(/subject/);

    ({ state, binding } = await startLogin());
    vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce(
      grantResult({ access_token: 'at', sub: 'u' }),
    );
    await expect(
      completeLogin(new URL(`https://app.test/auth/callback?code=a&state=${state}`), binding),
    ).rejects.toThrow(/expires_in/);
  });
});

describe('awaitLoginOutcome', () => {
  const SESSION_ID = 's'.repeat(43);

  async function claimed(): Promise<{ state: string; binding: string; callback: URL }> {
    const { url, binding } = await beginLogin({ returnTo: '/orders' });
    const state = url.searchParams.get('state') ?? '';
    const callback = new URL(`https://app.test/auth/callback?code=abc&state=${state}`);
    vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
      grantResult({ access_token: 'at', id_token: 'idt', expiresIn: 300, sub: 'u' }),
    );
    await completeLogin(callback, binding);
    return { state, binding, callback };
  }

  it('hands a twin in the same browser the outcome its winner settled, session included', async () => {
    const { state, binding } = await claimed();
    await settleLogin(state, binding, {
      signedIn: true,
      location: '/orders',
      sessionId: SESSION_ID,
    });

    expect(await awaitLoginOutcome(state, binding)).toEqual({
      signedIn: true,
      location: '/orders',
      sessionId: SESSION_ID,
    });
    // CR-13: the raw session id never sits in Valkey.
    expect(await redis.get(`pt:oidc:redeem:${state}`)).not.toContain(SESSION_ID);
  });

  it('waits while the winner is still running', async () => {
    const { state, binding } = await claimed();
    const twin = awaitLoginOutcome(state, binding);
    setTimeout(() => {
      void settleLogin(state, binding, { signedIn: true, location: '/orders' });
    }, 150);
    expect(await twin).toEqual({ signedIn: true, location: '/orders' });
  });

  it('refuses a twin with another login cookie at once, without waiting for the winner', async () => {
    const { state } = await claimed();
    const started = performance.now();
    expect(await awaitLoginOutcome(state, 'x'.repeat(43), 1000)).toBeNull();
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('lets at most three twins per state wait in one process; the next one is told to retry', async () => {
    const { state, binding } = await claimed();
    const waiting = [1, 2, 3].map(() => awaitLoginOutcome(state, binding, 1000));
    await expect(awaitLoginOutcome(state, binding, 1000)).rejects.toBeInstanceOf(
      LoginRetryLaterError,
    );
    await settleLogin(state, binding, { signedIn: true, location: '/orders' });
    for (const twin of await Promise.all(waiting)) {
      expect(twin).toEqual({ signedIn: true, location: '/orders' });
    }
    // The slots are free again.
    expect(await awaitLoginOutcome(state, binding)).toEqual({
      signedIn: true,
      location: '/orders',
    });
  });

  it('frees a waiting slot when the store fails mid-wait', async () => {
    const { state, binding } = await claimed();
    const get = vi.spyOn(redis, 'get');
    // Each of three twins reads the marker, then fails on its first poll.
    for (let i = 0; i < 3; i++) {
      get.mockImplementationOnce((key) => redis.getBuffer(key).then((b) => b?.toString() ?? null));
    }
    get.mockRejectedValueOnce(new Error('ECONNRESET'));
    get.mockRejectedValueOnce(new Error('ECONNRESET'));
    get.mockRejectedValueOnce(new Error('ECONNRESET'));
    const failed = await Promise.allSettled([1, 2, 3].map(() => awaitLoginOutcome(state, binding)));
    expect(failed.every((r) => r.status === 'rejected')).toBe(true);
    get.mockRestore();

    // Had a slot leaked, this fourth twin would be told to retry instead of waiting and giving up.
    expect(await awaitLoginOutcome(state, binding, 150)).toBeNull();
  });

  it('tells a twin to retry when the login store cannot answer, rather than report a miss', async () => {
    const { state, binding } = await claimed();
    vi.spyOn(redis, 'get').mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(awaitLoginOutcome(state, binding)).rejects.toBeInstanceOf(LoginRetryLaterError);
  });

  it('tells a callback to retry when the claim cannot reach the login store', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/orders' });
    const state = url.searchParams.get('state') ?? '';
    vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(
      completeLogin(new URL(`https://app.test/auth/callback?code=abc&state=${state}`), binding),
    ).rejects.toBeInstanceOf(LoginRetryLaterError);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('gives up when the winner never settles', async () => {
    const { state, binding } = await claimed();
    expect(await awaitLoginOutcome(state, binding, 250)).toBeNull();
  });

  it('gives nothing to a browser without that login cookie, or with another one', async () => {
    const { state, binding } = await claimed();
    await settleLogin(state, binding, {
      signedIn: true,
      location: '/orders',
      sessionId: SESSION_ID,
    });

    expect(await awaitLoginOutcome(state, undefined)).toBeNull();
    expect(await awaitLoginOutcome(state, 'x'.repeat(43))).toBeNull();
  });

  it('answers at once for an unknown, missing or malformed state', async () => {
    const started = performance.now();
    expect(await awaitLoginOutcome('a'.repeat(43), 'b'.repeat(43))).toBeNull();
    expect(await awaitLoginOutcome(null, 'b'.repeat(43))).toBeNull();
    expect(await awaitLoginOutcome('bad state!', 'b'.repeat(43))).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('leaves no failure for the real browser when a callback without its login cookie burns the state', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/orders' });
    const state = url.searchParams.get('state') ?? '';
    const callback = new URL(`https://app.test/auth/callback?code=abc&state=${state}`);
    await expect(completeLogin(callback, undefined)).rejects.toBeInstanceOf(LoginBindingError);

    expect(await redis.exists(`pt:oidc:redeem:${state}`)).toBe(0);
    expect(await awaitLoginOutcome(state, binding)).toBeNull();
  });

  it('records a failed redemption for its twin, with no location and not signed in', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/orders' });
    const state = url.searchParams.get('state') ?? '';
    vi.mocked(client.authorizationCodeGrant).mockRejectedValue(new Error('nonce mismatch'));
    await expect(
      completeLogin(new URL(`https://app.test/auth/callback?code=abc&state=${state}`), binding),
    ).rejects.toThrow('nonce mismatch');

    expect(await awaitLoginOutcome(state, binding)).toEqual({ signedIn: false });
  });
});

describe('foreignIssuer', () => {
  const callback = (query: string) => new URL(`https://app.test/auth/callback?code=c${query}`);
  const advertising = new client.Configuration(
    {
      issuer: 'https://auth.test',
      authorization_endpoint: 'https://auth.test/oauth/v2/authorize',
      token_endpoint: 'https://auth.test/oauth/v2/token',
      jwks_uri: 'https://auth.test/oauth/v2/keys',
      authorization_response_iss_parameter_supported: true,
    },
    'client-123',
    undefined,
    client.None(),
  );

  it('refuses another issuer, or several', async () => {
    expect(await foreignIssuer(callback('&iss=https%3A%2F%2Fevil.example'))).toBe(true);
    expect(
      await foreignIssuer(callback('&iss=https%3A%2F%2Fauth.test&iss=https%3A%2F%2Fauth.test')),
    ).toBe(true);
    expect(await foreignIssuer(callback('&iss=https%3A%2F%2Fauth.test'))).toBe(false);
  });

  it('accepts a missing iss only from a provider that does not promise one', async () => {
    expect(await foreignIssuer(callback(''))).toBe(false);
    __resetOidcForTests();
    vi.mocked(client.discovery).mockResolvedValue(advertising);
    expect(await foreignIssuer(callback(''))).toBe(true);
    expect(await foreignIssuer(callback('&iss=https%3A%2F%2Fauth.test'))).toBe(false);
  });
});

// ZITADEL v4.20.1 checks prompt=login only in its login UI. Its server links any live session to the request, so
// a session picked from the account list would come back here with the old auth_time.
describe('completeLogin after a freshSignIn login', () => {
  const NOW = T0 / 1000;

  async function forcedLogin(authTime: number | null) {
    const { url, binding } = await beginLogin({
      returnTo: '/',
      prompt: 'login',
      maxAge: 0,
      freshSignIn: true,
    });
    const state = url.searchParams.get('state') ?? '';
    vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce(
      grantResult({
        access_token: 'at',
        id_token: 'idt',
        expiresIn: 300,
        sub: 'u',
        authTime,
      }),
    );
    return completeLogin(new URL(`https://app.test/auth/callback?code=a&state=${state}`), binding);
  }

  it('accepts a sign-in made after the login began', async () => {
    vi.setSystemTime(T0 + 45_000); // password and TOTP typed in 45 s
    await expect(forcedLogin(NOW + 40)).resolves.toMatchObject({ sub: 'u' });
  });

  it('accepts up to 60 s of clock difference with ZITADEL', async () => {
    await expect(forcedLogin(NOW - 60)).resolves.toMatchObject({ sub: 'u' });
  });

  it('refuses a reused ZITADEL session: auth_time from before the login began', async () => {
    await expect(forcedLogin(NOW - 3_700)).rejects.toBeInstanceOf(StaleSignInError);
    await expect(forcedLogin(NOW - 61)).rejects.toBeInstanceOf(StaleSignInError);
  });

  it('refuses an ID token without auth_time', async () => {
    await expect(forcedLogin(null)).rejects.toBeInstanceOf(StaleSignInError);
  });
});

// X-C06. A login that did not ask for a fresh sign-in ("plain") must still come from a sign-in within the idle limit.
const NOW = T0 / 1000;
const IDLE_LOCATION = '/auth/login?prompt=login&returnTo=%2Forders';

async function startLogin(
  options: Parameters<typeof beginLogin>[0],
  grant: { authTime?: number | null; id_token?: string } = {},
) {
  const { url, binding } = await beginLogin(options);
  const state = url.searchParams.get('state') ?? '';
  vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce(
    grantResult({ access_token: 'at', expiresIn: 300, sub: 'u', ...grant }),
  );
  const finish = () =>
    completeLogin(new URL(`https://app.test/auth/callback?code=a&state=${state}`), binding);
  return { state, binding, finish };
}

describe('completeLogin: the idle rule (X-C06)', () => {
  it.each([
    [NOW - 3660, 'accepted'],
    [NOW - 3661, 'refused'],
    [null, 'refused'],
  ] as const)('plain login: auth_time %s is %s', async (authTime, verdict) => {
    const login = await startLogin({ returnTo: '/orders' }, { authTime, id_token: 'idt' });
    if (verdict === 'accepted') {
      await expect(login.finish()).resolves.toMatchObject({ sub: 'u' });
      return;
    }
    const err = await login.finish().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IdleSignInError);
    expect((err as IdleSignInError).location).toBe(IDLE_LOCATION);
    expect(checkSignIn).not.toHaveBeenCalled();
  });

  it('a twin of a refused idle sign-in follows the same redirect', async () => {
    const login = await startLogin({ returnTo: '/orders' }, { authTime: NOW - 7200 });
    await expect(login.finish()).rejects.toBeInstanceOf(IdleSignInError);
    const stored = JSON.parse((await redis.get(`pt:oidc:redeem:${login.state}`)) ?? '{}') as {
      signedIn?: boolean;
      location?: string;
    };
    expect(stored).toMatchObject({ signedIn: false, location: IDLE_LOCATION });
    await expect(awaitLoginOutcome(login.state, login.binding)).resolves.toEqual({
      signedIn: false,
      location: IDLE_LOCATION,
    });
  });
});

describe('completeLogin: the dev account switch (X-C06, X-C07)', () => {
  const devSwitch = { prompt: 'login', returnTo: '/', devAccountSwitch: true } as const;

  it('allows a marked dev switch with dev tools enabled and keeps the OIDC binding checks', async () => {
    vi.stubEnv('BOS_DEV_TOOLS', '1');
    const login = await startLogin(devSwitch, { authTime: null, id_token: 'idt' });
    const pending = pendingLogin(login.binding, login.state);
    expect(pending).toMatchObject({ devAccountSwitch: true });
    await expect(completeLogin(callbackFor(login.state), undefined)).rejects.toBeInstanceOf(
      LoginBindingError,
    );
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
    await expect(login.finish()).resolves.toMatchObject({ sub: 'u' });
    expect(client.authorizationCodeGrant).toHaveBeenCalledWith(config, expect.any(URL), {
      pkceCodeVerifier: pending?.codeVerifier,
      expectedState: login.state,
      expectedNonce: pending?.nonce,
      idTokenExpected: true,
    });
    expect(checkSignIn).not.toHaveBeenCalled();
  });

  it.each(['0', undefined])('does not mark a switch when dev tools are off (%s)', async (flag) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BOS_DEV_TOOLS', flag);
    const login = await startLogin(devSwitch, { authTime: null });
    const pending = pendingLogin(login.binding, login.state);
    expect(pending).toBeDefined();
    expect(pending).not.toHaveProperty('devAccountSwitch');
    await expect(login.finish()).rejects.toBeInstanceOf(IdleSignInError);
  });

  it('does not honour a dev switch cookie after dev tools are disabled', async () => {
    vi.stubEnv('BOS_DEV_TOOLS', '1');
    const login = await startLogin(devSwitch, { authTime: null });
    expect(pendingLogin(login.binding, login.state)).toMatchObject({ devAccountSwitch: true });
    vi.stubEnv('BOS_DEV_TOOLS', '0');
    await expect(login.finish()).rejects.toBeInstanceOf(IdleSignInError);
  });

  it('still requires fresh authentication for a normal sign-in with dev tools enabled', async () => {
    vi.stubEnv('BOS_DEV_TOOLS', '1');
    const login = await startLogin({ prompt: 'login', returnTo: '/' }, { authTime: null });
    const pending = pendingLogin(login.binding, login.state);
    expect(pending).toBeDefined();
    expect(pending).not.toHaveProperty('devAccountSwitch');
    await expect(login.finish()).rejects.toBeInstanceOf(IdleSignInError);

    vi.mocked(checkSignIn).mockResolvedValue({ result: 'stale' });
    const stale = await startLogin({ returnTo: '/' }, { authTime: NOW, id_token: 'idt' });
    await expect(stale.finish()).rejects.toBeInstanceOf(IdleSignInError);
    expect(checkSignIn).toHaveBeenCalled();
  });
});

// A one-time code alone moves auth_time, so the API reads when the ZITADEL session's first factor was checked.
describe('completeLogin: the password check (X-C06)', () => {
  const fresh = { returnTo: '/', prompt: 'login', maxAge: 0, freshSignIn: true } as const;

  it('sends the threshold to the sign-in check', async () => {
    const plain = await startLogin(
      { returnTo: '/orders' },
      { authTime: NOW - 100, id_token: 'idt' },
    );
    await plain.finish();
    expect(checkSignIn).toHaveBeenLastCalledWith('at', 'idt', NOW - 3660);

    const forced = await startLogin(fresh, { authTime: NOW + 5, id_token: 'idt' });
    await forced.finish();
    expect(checkSignIn).toHaveBeenLastCalledWith('at', 'idt', NOW - 60);
  });

  it.each([
    ['plain login', { returnTo: '/orders' }, IdleSignInError],
    ['fresh sign-in', fresh, StaleSignInError],
  ] as const)('a stale first factor refuses: %s', async (_name, options, refusal) => {
    vi.mocked(checkSignIn).mockResolvedValue({ result: 'stale' });
    const login = await startLogin(options, { authTime: NOW, id_token: 'idt' });
    await expect(login.finish()).rejects.toBeInstanceOf(refusal);
  });

  it('an unknown answer (identity server down) lets the sign-in through and logs', async () => {
    vi.mocked(checkSignIn).mockResolvedValue({ result: 'unknown', reason: 'identity_server' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const login = await startLogin({ returnTo: '/orders' }, { authTime: NOW, id_token: 'idt' });
      await expect(login.finish()).resolves.toMatchObject({ sub: 'u' });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toEqual({
        event: 'auth.password_check_unknown',
        reason: 'identity_server',
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('no ID token: no check, rejected', async () => {
    const login = await startLogin({ returnTo: '/orders' }, { authTime: NOW });
    const err = await login.finish().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignInRejectedError);
    expect((err as SignInRejectedError).reason).toBe('no_id_token');
    expect(checkSignIn).not.toHaveBeenCalled();
  });

  it.each([
    [
      'another user',
      () => Promise.resolve({ result: 'rejected', reason: 'session_user_mismatch' } as const),
      'session_user_mismatch',
    ],
    [
      'a bad ID token',
      () => Promise.resolve({ result: 'rejected', reason: 'id_token_invalid' } as const),
      'id_token_invalid',
    ],
    ['the API call failed', () => Promise.reject(new Error('down')), 'request_failed'],
  ] as const)(
    'a rejected or failed check aborts the sign-in: %s',
    async (_name, answer, reason) => {
      vi.mocked(checkSignIn).mockImplementation(answer);
      const login = await startLogin(
        { returnTo: '/orders' },
        { authTime: NOW - 100, id_token: 'idt' },
      );
      const err = await login.finish().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SignInRejectedError);
      expect((err as SignInRejectedError).reason).toBe(reason);
      const stored = JSON.parse(
        (await redis.get(`pt:oidc:redeem:${login.state}`)) ?? '{}',
      ) as Record<string, unknown>;
      expect(stored).toMatchObject({ signedIn: false });
      expect(stored).not.toHaveProperty('location');
    },
  );
});

// Lead ruling on X-C06 Q1: the API's tenancy layer refuses a caller with no access (no role, not active, another
// tenant) with 403 before any route runs. That sign-in must still reach /no-access, so the check is skipped for
// exactly those refusals; the callback then requires /v1/me to refuse too.
describe('completeLogin: a caller the API refuses access (X-C06 Q1)', () => {
  /** The body the API's ErrorBodyFilter sends for every non-2xx answer (ErrorBodySchema). */
  const apiError = (code: string, reason: string) => ({
    error: { code, message: 'Forbidden', correlationId: 'corr-1', reason },
  });

  it.each(['no_permission', 'inactive_user'])(
    'a tenancy 403 (%s) skips the password check and says so',
    async (reason) => {
      vi.mocked(checkSignIn).mockRejectedValue(
        new ApiError(403, 'POST failed with 403', apiError('forbidden', reason)),
      );
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const login = await startLogin({ returnTo: '/orders' }, { authTime: NOW, id_token: 'idt' });
        await expect(login.finish()).resolves.toMatchObject({
          sub: 'u',
          passwordCheckSkipped: true,
        });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toEqual({
          event: 'auth.password_check_skipped',
          reason: 'no_access',
        });
      } finally {
        warn.mockRestore();
      }
    },
  );

  it.each([
    ['another 403 reason', new ApiError(403, 'x', apiError('forbidden', 'out_of_scope'))],
    ['a 403 without a body', new ApiError(403, 'x')],
    ['a 401', new ApiError(401, 'x', apiError('unauthenticated', 'no_permission'))],
    [
      'a 403 body without the error envelope',
      new ApiError(403, 'x', { code: 'forbidden', reason: 'no_permission' }),
    ],
  ])('any other refusal is rejected: %s', async (_name, error) => {
    vi.mocked(checkSignIn).mockRejectedValue(error);
    const login = await startLogin({ returnTo: '/orders' }, { authTime: NOW, id_token: 'idt' });
    const err = await login.finish().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignInRejectedError);
    expect((err as SignInRejectedError).reason).toBe('request_failed');
  });

  it('a fresh login records no skip', async () => {
    const login = await startLogin({ returnTo: '/orders' }, { authTime: NOW, id_token: 'idt' });
    await expect(login.finish()).resolves.not.toHaveProperty('passwordCheckSkipped');
  });
});

describe('refreshTokens', () => {
  it('runs a refresh grant and maps the response', async () => {
    vi.mocked(client.refreshTokenGrant).mockResolvedValue(
      grantResult<RefreshResult>({ access_token: 'at2', refresh_token: 'rt2', expiresIn: 120 }),
    );
    await expect(refreshTokens('rt1')).resolves.toEqual({
      accessToken: 'at2',
      refreshToken: 'rt2',
      accessExp: T0 / 1000 + 120,
    });
    expect(client.refreshTokenGrant).toHaveBeenCalledWith(config, 'rt1');
  });

  it('propagates a failed refresh', async () => {
    vi.mocked(client.refreshTokenGrant).mockRejectedValue(new Error('invalid_grant'));
    await expect(refreshTokens('rt1')).rejects.toThrow('invalid_grant');
  });
});

describe('endSessionUrl', () => {
  // Without id_token_hint ZITADEL's end_session leaves the user's ZITADEL session alive, and the
  // next visit signs straight back in. The hint travels in the redirect URL (the CR-05a
  // exposure, accepted: the ID token is not a bearer credential for the API). client_id ties
  // post_logout_redirect_uri to the client either way.
  it('sends the ID token hint, the client id and the post-logout redirect when given a hint', async () => {
    const url = await endSessionUrl({ idTokenHint: 'idt-1' });
    expect(url.origin + url.pathname).toBe('https://auth.test/oidc/v1/end_session');
    expect(url.searchParams.get('id_token_hint')).toBe('idt-1');
    expect(url.searchParams.get('client_id')).toBe('client-123');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://app.test/');
  });

  it('sends no id_token_hint without one, but still the client id and the redirect', async () => {
    for (const url of [await endSessionUrl(), await endSessionUrl({})]) {
      expect(url.origin + url.pathname).toBe('https://auth.test/oidc/v1/end_session');
      expect(url.searchParams.has('id_token_hint')).toBe(false);
      expect(url.searchParams.get('client_id')).toBe('client-123');
      expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://app.test/');
    }
  });
});

// X-C07: the pending sign-in travels in the sealed LOGIN_COOKIE; Valkey holds only each callback's claim and outcome.
describe('the sealed login cookie (X-C07)', () => {
  const signedInGrant = () =>
    vi
      .mocked(client.authorizationCodeGrant)
      .mockResolvedValue(
        grantResult({ access_token: 'at', id_token: 'idt', expiresIn: 300, sub: 'u' }),
      );

  it('beginLogin writes nothing to Valkey and returns a sealed cookie holding the state', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/x' });
    const state = url.searchParams.get('state') ?? '';
    expect(await redis.keys('*')).toEqual([]);
    expect(openLoginCookie(binding, 'pt:login', ring(), nowSeconds())).toEqual([
      expect.objectContaining({ state, returnTo: '/x', exp: nowSeconds() + 600 }),
    ]);

    const second = await beginLogin({ returnTo: '/y', binding });
    expect(
      openLoginCookie(second.binding, 'pt:login', ring(), nowSeconds()).map((e) => e.state),
    ).toEqual([state, second.url.searchParams.get('state')]);
    expect(await redis.keys('*')).toEqual([]);
  });

  it("completeLogin refuses a callback without the browser's cookie before any token request", async () => {
    const { url, binding } = await beginLogin({ returnTo: '/x' });
    const state = url.searchParams.get('state') ?? '';
    const entry = pendingLogin(binding, state);
    if (entry === undefined) throw new Error('no entry');

    const otherState = sealLoginCookie(
      [{ ...entry, state: 'o'.repeat(43) }],
      loginCookieAad('portal'),
      ring(),
    );
    const workspaceAad = sealLoginCookie([entry], loginCookieAad('workspace'), ring());
    for (const cookie of [undefined, otherState, workspaceAad]) {
      await expect(completeLogin(callbackFor(state), cookie)).rejects.toBeInstanceOf(
        LoginBindingError,
      );
    }
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
    expect(await redis.keys('*')).toEqual([]);
  });

  it('a second callback for the same state is a twin, and finds the outcome', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/x' });
    const state = url.searchParams.get('state') ?? '';
    signedInGrant();

    await expect(completeLogin(callbackFor(state), binding)).resolves.toMatchObject({ sub: 'u' });
    await expect(completeLogin(callbackFor(state), binding)).rejects.toBeInstanceOf(
      LoginStateExpiredError,
    );
    await settleLogin(state, binding, { signedIn: true, location: '/x' });
    expect(await awaitLoginOutcome(state, binding)).toEqual({ signedIn: true, location: '/x' });
    const ttl = await redis.ttl(`pt:oidc:redeem:${state}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  });

  // R-90 B-1: the state is used once for as long as its cookie entry lives, not just while the marker does.
  it('refuses a replay after the outcome expires, and a twin after the claim marker expires', async () => {
    const done = await beginLogin({ returnTo: '/x' });
    const doneState = done.url.searchParams.get('state') ?? '';
    signedInGrant();
    await completeLogin(callbackFor(doneState), done.binding);
    await settleLogin(doneState, done.binding, { signedIn: true, location: '/x' });
    vi.setSystemTime(Date.now() + 61_000);
    await expect(completeLogin(callbackFor(doneState), done.binding)).rejects.toBeInstanceOf(
      LoginStateExpiredError,
    );
    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);

    const slow = await beginLogin({ returnTo: '/x' });
    const slowState = slow.url.searchParams.get('state') ?? '';
    vi.mocked(client.authorizationCodeGrant).mockReturnValue(
      new Promise<GrantResult>(() => undefined),
    );
    void completeLogin(callbackFor(slowState), slow.binding);
    await vi.waitFor(async () => {
      expect(await redis.exists(`pt:oidc:redeem:${slowState}`)).toBe(1);
    });
    vi.setSystemTime(Date.now() + 46_000);
    expect(await redis.exists(`pt:oidc:redeem:${slowState}`)).toBe(0);
    await expect(completeLogin(callbackFor(slowState), slow.binding)).rejects.toBeInstanceOf(
      LoginStateExpiredError,
    );
    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(2);
  });

  it('a claim the store does not answer leaves the state free for the retry', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/x' });
    const state = url.searchParams.get('state') ?? '';
    signedInGrant();
    vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(completeLogin(callbackFor(state), binding)).rejects.toBeInstanceOf(
      LoginRetryLaterError,
    );
    expect(await redis.keys('*')).toEqual([]);
    await expect(completeLogin(callbackFor(state), binding)).resolves.toMatchObject({ sub: 'u' });
  });

  it('two overlapping callbacks: the one refused always finds the in-progress marker', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/x' });
    const state = url.searchParams.get('state') ?? '';
    vi.mocked(client.authorizationCodeGrant).mockReturnValue(
      new Promise<GrantResult>(() => undefined),
    );
    // After every write, whoever sees `used` must also see the marker: never a claim a twin would read as a miss.
    const markerWhenUsed: (string | null)[] = [];
    const check = async () => {
      if ((await redis.exists(`pt:oidc:used:${state}`)) === 1) {
        markerWhenUsed.push(await redis.get(`pt:oidc:redeem:${state}`));
      }
    };
    for (const method of ['set', 'eval'] as const) {
      const real = redis[method].bind(redis) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(redis, method).mockImplementation((...args: unknown[]) =>
        real(...args).then(async (reply) => {
          await check();
          return reply;
        }),
      );
    }
    void completeLogin(callbackFor(state), binding);
    const twin = await completeLogin(callbackFor(state), binding).catch((e: unknown) => e);
    expect(twin).toBeInstanceOf(LoginStateExpiredError);
    expect(markerWhenUsed.length).toBeGreaterThan(0);
    for (const marker of markerWhenUsed) expect(marker).toMatch(/^redeeming:/);
    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
  });

  it('does not claim an entry that expired while the store was connecting', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/x' });
    const state = url.searchParams.get('state') ?? '';
    vi.setSystemTime(Date.now() + 599_000);
    const ready = redis.status;
    Object.assign(redis, { status: 'connecting' });
    const pending = completeLogin(callbackFor(state), binding).catch((e: unknown) => e);
    vi.setSystemTime(Date.now() + 2_000);
    Object.assign(redis, { status: ready });
    redis.emit('ready');
    expect(await pending).toBeInstanceOf(LoginBindingError);
    expect(await redis.keys('*')).toEqual([]);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  // R-90 B-2: another tab reseals the cookie, so the twin may carry a newer cookie than its winner did.
  it("a twin with the browser's newer cookie still finds the outcome, session included", async () => {
    const tabA = await beginLogin({ returnTo: '/a' });
    const stateA = tabA.url.searchParams.get('state') ?? '';
    const tabB = await beginLogin({ returnTo: '/b', binding: tabA.binding });
    signedInGrant();

    await completeLogin(callbackFor(stateA), tabA.binding);
    await settleLogin(stateA, tabA.binding, {
      signedIn: true,
      location: '/a',
      sessionId: 's'.repeat(43),
    });
    expect(await awaitLoginOutcome(stateA, tabB.binding)).toEqual({
      signedIn: true,
      location: '/a',
      sessionId: 's'.repeat(43),
    });
    // A cookie without this sign-in's entry gets nothing, and reads no Valkey.
    const get = vi.spyOn(redis, 'get');
    const other = await beginLogin({ returnTo: '/' });
    expect(await awaitLoginOutcome(stateA, other.binding)).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  // R-90 B-3: one process claims at most BOS_LOGIN_CLAIMS_PER_MINUTE states a minute, before any Valkey write.
  it('caps the claims a process makes in a minute and tells the rest to retry', async () => {
    vi.stubEnv('BOS_LOGIN_CLAIMS_PER_MINUTE', '2');
    __resetOidcForTests();
    signedInGrant();
    let binding: string | undefined;
    const states: string[] = [];
    for (let i = 0; i < 3; i++) {
      const started = await beginLogin({
        returnTo: '/',
        ...(binding !== undefined && { binding }),
      });
      binding = started.binding;
      states.push(started.url.searchParams.get('state') ?? '');
    }
    const cookie = binding as string;
    await completeLogin(callbackFor(states[0] as string), cookie);
    await completeLogin(callbackFor(states[1] as string), cookie);
    const claim = vi.spyOn(redis, 'eval');
    await expect(completeLogin(callbackFor(states[2] as string), cookie)).rejects.toBeInstanceOf(
      LoginRetryLaterError,
    );
    expect(claim).not.toHaveBeenCalled();
    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + 60_000);
    await expect(completeLogin(callbackFor(states[2] as string), cookie)).resolves.toMatchObject({
      sub: 'u',
    });
  });
});
