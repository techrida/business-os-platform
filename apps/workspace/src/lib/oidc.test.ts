import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

import type { Redis } from 'ioredis';
import * as client from 'openid-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetEnvForTests } from './env';
import {
  __resetOidcForTests,
  __setOidcRedisForTests,
  awaitLoginOutcome,
  beginLogin,
  completeLogin,
  endSessionUrl,
  foreignIssuer,
  getOidcConfig,
  getOidcRedis,
  IdleSignInError,
  LOGIN_COOKIE,
  LOGIN_COOKIE_MAX_AGE,
  LoginBindingError,
  LoginRetryLaterError,
  OIDC_SCOPES,
  refreshTokens,
  settleLogin,
  SignInRejectedError,
  StaleSignInError,
} from './oidc';
import { __setRedisForTests } from './session';
import { ApiError, checkSignIn } from './api';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
// The real ApiError, so the tenancy-refusal check's `instanceof` runs as in production.
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  checkSignIn: vi.fn(),
}));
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
  WORKSPACE_PUBLIC_URL: 'https://app.test',
  API_INTERNAL_URL: 'http://api:3001',
  VALKEY_URL: 'redis://valkey.test:6379',
  OIDC_STATE_VALKEY_URL: 'redis://valkey-oidc.test:6380',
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

/** The OIDC state client. */
let redis: Redis;
/** The session client: login state must never land here (CR-03). */
let sessionRedis: Redis;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  __resetEnvForTests();
  __resetOidcForTests();
  redis = new RedisMock();
  await redis.flushall();
  __setOidcRedisForTests(redis);
  // ioredis-mock instances share data, so separation is asserted with spies on this one.
  sessionRedis = new RedisMock();
  __setRedisForTests(sessionRedis);
  vi.mocked(client.discovery).mockReset().mockResolvedValue(config);
  vi.mocked(client.authorizationCodeGrant).mockReset();
  vi.mocked(client.refreshTokenGrant).mockReset();
  vi.mocked(checkSignIn).mockReset().mockResolvedValue({ result: 'fresh' });
});

afterEach(() => {
  __setOidcRedisForTests(undefined);
  __setRedisForTests(undefined);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function pendingLogin(state: string) {
  const raw = await redis.get(`ws:oidc:${state}`);
  return raw === null
    ? null
    : (JSON.parse(raw) as {
        codeVerifier: string;
        nonce: string;
        returnTo: string;
        bindingHash: string;
      });
}

const sha256Hex = (v: string) => createHash('sha256').update(v).digest('hex');

describe('LOGIN_COOKIE', () => {
  it('is a __Host- cookie, so only this exact origin can set or read it', () => {
    expect(LOGIN_COOKIE).toBe('__Host-bos_login');
  });

  it('lives exactly as long as the stored login state', () => {
    expect(LOGIN_COOKIE_MAX_AGE).toBe(600);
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
    const { url } = await beginLogin({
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
    const pending = await pendingLogin(state);
    expect(pending).not.toBeNull();
    expect(pending?.returnTo).toBe('/orders');
    expect(p.get('nonce')).toBe(pending?.nonce);
    expect(p.get('code_challenge')).toBe(
      await client.calculatePKCECodeChallenge(pending?.codeVerifier ?? ''),
    );
    // The verifier never leaves the server.
    expect(url.href).not.toContain(pending?.codeVerifier);
    const ttl = await redis.ttl(`ws:oidc:${state}`);
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it('uses a fresh state, nonce and verifier per login', async () => {
    const { url: a } = await beginLogin({ returnTo: '/' });
    const { url: b } = await beginLogin({ returnTo: '/' });
    expect(a.searchParams.get('state')).not.toBe(b.searchParams.get('state'));
    expect(a.searchParams.get('nonce')).not.toBe(b.searchParams.get('nonce'));
    expect(a.searchParams.get('code_challenge')).not.toBe(b.searchParams.get('code_challenge'));
  });

  it('reuses a well-formed binding it is given and makes a fresh one for anything else', async () => {
    const reused = await beginLogin({ returnTo: '/', binding: 'c'.repeat(43) });
    expect(reused.binding).toBe('c'.repeat(43));
    const pending = await pendingLogin(reused.url.searchParams.get('state') ?? '');
    expect(pending?.bindingHash).toBe(sha256Hex('c'.repeat(43)));

    const fresh = await beginLogin({ returnTo: '/', binding: 'short' });
    expect(fresh.binding).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fresh.binding).not.toBe('short');
  });

  it('returns a fresh 32-byte browser binding and stores only its SHA-256', async () => {
    const a = await beginLogin({ returnTo: '/' });
    const b = await beginLogin({ returnTo: '/' });
    expect(a.binding).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes, base64url, no padding
    expect(Buffer.from(a.binding, 'base64url')).toHaveLength(32);
    expect(a.binding).not.toBe(b.binding);

    const pending = await pendingLogin(a.url.searchParams.get('state') ?? '');
    expect(pending?.bindingHash).toBe(sha256Hex(a.binding));
    // Neither the binding nor its hash goes to the IdP, and Valkey never sees the raw value.
    expect(a.url.href).not.toContain(a.binding);
    expect(a.url.href).not.toContain(sha256Hex(a.binding));
    expect(JSON.stringify(pending)).not.toContain(a.binding);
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
    const { url } = await beginLogin({
      returnTo: '//evil.example',
      prompt: 'bogus' as 'login',
    });
    expect(url.searchParams.has('prompt')).toBe(false);
    expect(url.searchParams.has('login_hint')).toBe(false);
    expect((await pendingLogin(url.searchParams.get('state') ?? ''))?.returnTo).toBe('/');
  });
});

describe('completeLogin', () => {
  async function startLogin(returnTo = '/orders') {
    const { url, binding } = await beginLogin({ returnTo });
    const state = url.searchParams.get('state') ?? '';
    const pending = await pendingLogin(state);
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
    expect(await redis.exists(`ws:oidc:${state}`)).toBe(1);
  });

  it('is single use: a replayed callback fails without a second code exchange', async () => {
    const { state, binding } = await startLogin();
    vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
      grantResult({ access_token: 'at', id_token: 'idt', expiresIn: 300, sub: 'u' }),
    );
    const callback = new URL(`https://app.test/auth/callback?code=abc&state=${state}`);

    await completeLogin(callback, binding);
    expect(await redis.exists(`ws:oidc:${state}`)).toBe(0);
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
  it('refuses a callback without the login cookie, before any token request, and burns the state', async () => {
    const { state, binding } = await startLogin();
    const callback = new URL(`https://app.test/auth/callback?code=abc&state=${state}`);

    const err = await completeLogin(callback, undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoginBindingError);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
    expect(await redis.exists(`ws:oidc:${state}`)).toBe(0);
    // The state is gone, so even the right cookie cannot finish this login afterwards.
    await expect(completeLogin(callback, binding)).rejects.toThrow(/already used/);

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
      expect(await redis.exists(`ws:oidc:${state}`)).toBe(0);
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

  it('treats a stored login without a binding hash as corrupt', async () => {
    const state = 'z'.repeat(43);
    await redis.set(
      `ws:oidc:${state}`,
      JSON.stringify({ codeVerifier: 'v'.repeat(43), nonce: 'n', returnTo: '/' }),
    );
    await expect(
      completeLogin(new URL(`https://app.test/auth/callback?code=abc&state=${state}`), 'b'),
    ).rejects.toThrow(/corrupt/);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('rejects an unknown state', async () => {
    await expect(
      completeLogin(
        new URL(`https://app.test/auth/callback?code=abc&state=${'x'.repeat(43)}`),
        'b',
      ),
    ).rejects.toThrow(/unknown/);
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
    expect(await redis.get(`ws:oidc:redeem:${state}`)).not.toContain(SESSION_ID);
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

    expect(await redis.exists(`ws:oidc:redeem:${state}`)).toBe(0);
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
    const stored = JSON.parse((await redis.get(`ws:oidc:redeem:${login.state}`)) ?? '{}') as {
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

// The dev persona switcher sends prompt=login without freshSignIn: its ZITADEL session has only a user check, so the
// ID token has no auth_time.
describe('completeLogin: the dev account switch (X-C06)', () => {
  const devSwitch = { prompt: 'login', returnTo: '/', devAccountSwitch: true } as const;

  it('a dev account switch with dev tools on skips both checks', async () => {
    vi.stubEnv('BOS_DEV_TOOLS', '1');
    const login = await startLogin(devSwitch, { authTime: null });
    await expect(login.finish()).resolves.toMatchObject({ sub: 'u' });
    expect(checkSignIn).not.toHaveBeenCalled();
  });

  it('a dev account switch with dev tools off is an ordinary login', async () => {
    const login = await startLogin(devSwitch, { authTime: null });
    const pending = (await pendingLogin(login.state)) as Record<string, unknown> | null;
    expect(pending).not.toBeNull();
    expect(pending).not.toHaveProperty('devAccountSwitch');
    await expect(login.finish()).rejects.toBeInstanceOf(IdleSignInError);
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
        (await redis.get(`ws:oidc:redeem:${login.state}`)) ?? '{}',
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

// CR-03: login state lives on its own Valkey, so anonymous logins cannot fill the session server.
describe('OIDC state Valkey', () => {
  it('stores and consumes login state on the OIDC client, never on the session client', async () => {
    const sessionCalls = [
      vi.spyOn(sessionRedis, 'set'),
      vi.spyOn(sessionRedis, 'get'),
      vi.spyOn(sessionRedis, 'getdel'),
      vi.spyOn(sessionRedis, 'eval'),
    ];
    const oidcSet = vi.spyOn(redis, 'set');
    const oidcEval = vi.spyOn(redis, 'eval');

    const { url } = await beginLogin({ returnTo: '/' });
    const state = url.searchParams.get('state') as string;
    expect(oidcSet).toHaveBeenCalledWith(`ws:oidc:${state}`, expect.any(String), 'EX', 600);

    await completeLogin(
      new URL(`https://app.test/auth/callback?code=c&state=${state}`),
      'not-the-binding',
    ).catch(() => undefined);
    expect(oidcEval).toHaveBeenCalledWith(
      expect.any(String),
      2,
      `ws:oidc:${state}`,
      `ws:oidc:redeem:${state}`,
      'redeeming:',
      45,
    );
    for (const spy of sessionCalls) expect(spy).not.toHaveBeenCalled();
  });

  it('connects to OIDC_STATE_VALKEY_URL and fails fast in an outage', () => {
    __setOidcRedisForTests(undefined);
    const client = getOidcRedis();
    try {
      expect(client.options).toMatchObject({
        host: 'valkey-oidc.test',
        port: 6380,
        commandTimeout: 1000,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
      });
    } finally {
      client.disconnect();
    }
  });
});
