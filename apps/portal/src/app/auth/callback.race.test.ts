import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';

import type { Redis } from 'ioredis';
import * as client from 'openid-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetEnvForTests } from '@/lib/env';
import { __resetOidcForTests, __setOidcRedisForTests, beginLogin } from '@/lib/oidc';
import { __setRedisForTests, createSession } from '@/lib/session';

import { GET as callbackGET } from './callback/route';

/**
 * Raced and repeated callbacks, end to end through the real oidc and session libraries on an in-memory Valkey.
 * Only the network is stubbed: ZITADEL's discovery and token endpoint, and /v1/me. Each request has its own
 * cookie jar, like two requests from one browser that both left before either answer came back.
 */

vi.mock('server-only', () => ({}));

type Jar = { values: Map<string, string>; writes: Map<string, string> };
const requestJar = new AsyncLocalStorage<Jar>();
vi.mock('next/headers', () => ({
  cookies: () => {
    const jar = requestJar.getStore();
    if (!jar) throw new Error('cookies() outside a request');
    return Promise.resolve({
      get: (name: string) => {
        const value = jar.values.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => {
        jar.writes.set(name, value);
      },
    });
  },
}));

const { ApiError, getMe, checkSignIn } = vi.hoisted(() => ({
  ApiError: class ApiError extends Error {
    constructor(readonly status: number) {
      super(`api ${status}`);
    }
  },
  getMe: vi.fn(),
  checkSignIn: vi.fn().mockResolvedValue({ result: 'fresh' }),
}));
vi.mock('@/lib/api', () => ({ ApiError, getMe, checkSignIn }));

vi.mock('openid-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('openid-client')>();
  return { ...actual, discovery: vi.fn(), authorizationCodeGrant: vi.fn() };
});

const RedisMock = createRequire(import.meta.url)('ioredis-mock') as new () => Redis;

const ORIGIN = 'https://app.test';
const ENV = {
  OIDC_ISSUER: 'https://auth.test',
  OIDC_CLIENT_ID: 'client-123',
  OIDC_CLIENT_SECRET: 'client-secret',
  OIDC_REDIRECT_URI: `${ORIGIN}/auth/callback`,
  OIDC_AUDIENCE: 'proj-42',
  PORTAL_PUBLIC_URL: ORIGIN,
  API_INTERNAL_URL: 'http://api:3001',
  VALKEY_URL: 'redis://valkey.test:6379',
  OIDC_STATE_VALKEY_URL: 'redis://valkey-oidc.test:6380',
  SESSION_ENC_KEY: Buffer.alloc(32, 9).toString('base64'),
  SESSION_ENC_KEY_ID: 'k1',
};
const LOGIN_COOKIE = '__Host-bos_portal_login';
const SESSION_COOKIE = '__Host-bos_portal_session';
const SIGNED_IN_COOKIE = '__Host-bos_portal_signed_in';
const PARTY = '00000000-0000-4000-8000-000000000007';
const FAR_FUTURE = Math.floor(Date.now() / 1000) + 30 * 86400;

const config = new client.Configuration(
  {
    issuer: 'https://auth.test',
    authorization_endpoint: 'https://auth.test/oauth/v2/authorize',
    token_endpoint: 'https://auth.test/oauth/v2/token',
    jwks_uri: 'https://auth.test/oauth/v2/keys',
  },
  'client-123',
  undefined,
  client.None(),
);

function grant(): Awaited<ReturnType<typeof client.authorizationCodeGrant>> {
  return {
    access_token: 'access-1',
    refresh_token: 'refresh-1',
    id_token: 'id-1',
    token_type: 'bearer',
    expiresIn: () => 300,
    claims: () => ({ sub: 'user-1', auth_time: Math.floor(Date.now() / 1000) }),
  } as unknown as Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
}

let redis: Redis;

beforeEach(async () => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  __resetEnvForTests();
  __resetOidcForTests();
  redis = new RedisMock();
  await redis.flushall();
  __setOidcRedisForTests(redis);
  __setRedisForTests(redis);
  vi.mocked(client.discovery).mockReset().mockResolvedValue(config);
  vi.mocked(client.authorizationCodeGrant).mockReset().mockResolvedValue(grant());
  getMe
    .mockReset()
    .mockResolvedValue({ organizationId: 'org-1', orgKind: 'customer', partyId: PARTY, roles: [] });
});

afterEach(() => {
  __setOidcRedisForTests(undefined);
  __setRedisForTests(undefined);
  vi.unstubAllEnvs();
});

/** /auth/login's half: the stored state and the login cookie the browser now holds. */
async function startLogin(returnTo = '/orders'): Promise<{ state: string; binding: string }> {
  const { url, binding } = await beginLogin({ returnTo });
  return { state: url.searchParams.get('state') as string, binding };
}

/** One callback request with the browser's cookies; returns where it sent the browser and the cookies it set. */
async function callback(
  query: string,
  cookies: Record<string, string>,
): Promise<{ location: string; writes: Map<string, string> }> {
  const jar: Jar = { values: new Map(Object.entries(cookies)), writes: new Map() };
  const res = await requestJar.run(jar, () =>
    callbackGET(new Request(`http://0.0.0.0:3000/auth/callback${query}`)),
  );
  expect(res.status).toBe(303);
  return { location: res.headers.get('location') ?? '', writes: jar.writes };
}

async function sessionRecords(): Promise<string[]> {
  return redis.keys('pt:sess:*');
}

describe('GET /auth/callback, raced and repeated', () => {
  it('lands both callbacks of a double submit on returnTo with one session and one code exchange', async () => {
    const { state, binding } = await startLogin('/orders');
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(client.authorizationCodeGrant).mockImplementation(async () => {
      await held;
      return grant();
    });

    const cookies = { [LOGIN_COOKIE]: binding };
    const first = callback(`?code=c1&state=${state}`, cookies);
    const second = callback(`?code=c1&state=${state}`, cookies);
    // The second one is waiting on the first, which is still at the token endpoint.
    await new Promise((resolve) => setTimeout(resolve, 250));
    release();
    const [a, b] = await Promise.all([first, second]);

    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
    expect(a.location).toBe(`${ORIGIN}/orders`);
    expect(b.location).toBe(`${ORIGIN}/orders`);
    const sessionId = a.writes.get(SESSION_COOKIE);
    expect(sessionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b.writes.get(SESSION_COOKIE)).toBe(sessionId);
    expect(b.writes.get(SIGNED_IN_COOKIE)).toBe('1');
    expect(await sessionRecords()).toHaveLength(1);
    // The raw session id never sits in the login-state Valkey.
    const stored = await Promise.all((await redis.keys('pt:oidc:*')).map((k) => redis.get(k)));
    expect(stored.join('\n')).not.toContain(sessionId);
  });

  it('sends a replayed callback after a finished sign-in to the portal, with no second exchange', async () => {
    const { state, binding } = await startLogin('/orders');
    const done = await callback(`?code=c1&state=${state}`, { [LOGIN_COOKIE]: binding });
    const sessionId = done.writes.get(SESSION_COOKIE) as string;

    // Back or reload: the login cookie is gone (the first answer expired it), the session cookie is set.
    const replay = await callback(`?code=c1&state=${state}`, { [SESSION_COOKIE]: sessionId });

    expect(replay.location).toBe(`${ORIGIN}/`);
    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
    expect(replay.writes.has(SESSION_COOKIE)).toBe(false);
  });

  it('sends a callback without a state to the portal when the browser is signed in', async () => {
    const sessionId = await createSession({
      sub: 'user-1',
      orgId: 'org-1',
      orgKind: 'customer',
      partyId: PARTY,
      roles: [],
      accessToken: 'access-1',
      accessExp: FAR_FUTURE,
    });

    const res = await callback('?code=c1', { [SESSION_COOKIE]: sessionId });

    expect(res.location).toBe(`${ORIGIN}/`);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('restarts sign-in quietly for a callback without a state and no session', async () => {
    const res = await callback('?code=c1', {});
    expect(res.location).toBe(`${ORIGIN}/auth/login`);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  // A password reset asked for in one browser and finished from the mail link in another: ZITADEL completes the
  // first browser's auth request, so its code and state reach a browser that never held the login cookie.
  it('restarts sign-in once, with no code exchange, when the callback reaches a browser without the login cookie', async () => {
    const { state } = await startLogin('/orders');

    const res = await callback(`?code=c1&state=${state}`, {});

    expect(res.location).toBe(`${ORIGIN}/auth/login`);
    expect(res.writes.get('__Host-bos_portal_login_recovery')).toBe('1');
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
    expect(res.writes.get(SESSION_COOKIE)).toBeUndefined();
    expect(await sessionRecords()).toHaveLength(0);
  });

  it('shows the error when the restarted sign-in also reaches a browser without the login cookie', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { state } = await startLogin('/orders');

    const res = await callback(`?code=c1&state=${state}`, {
      '__Host-bos_portal_login_recovery': '1',
    });

    expect(res.location).toBe(`${ORIGIN}/auth/error?code=callback_failed`);
    expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('still shows the error for an IdP error, even to a signed-in browser', async () => {
    const sessionId = await createSession({
      sub: 'user-1',
      orgId: 'org-1',
      orgKind: 'customer',
      partyId: PARTY,
      roles: [],
      accessToken: 'access-1',
      accessExp: FAR_FUTURE,
    });
    const { state, binding } = await startLogin();

    const res = await callback(`?error=access_denied&state=${state}`, {
      [LOGIN_COOKIE]: binding,
      [SESSION_COOKIE]: sessionId,
    });

    expect(res.location).toBe(`${ORIGIN}/auth/error?code=idp_error`);
  });

  it('shows a twin the error of the callback it raced, instead of signing in again over it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { state, binding } = await startLogin('/orders');
    let fail!: () => void;
    const held = new Promise<void>((resolve) => {
      fail = resolve;
    });
    vi.mocked(client.authorizationCodeGrant).mockImplementation(async () => {
      await held;
      throw new Error('unexpected ID Token "nonce" claim value');
    });

    const cookies = { [LOGIN_COOKIE]: binding };
    const first = callback(`?code=c1&state=${state}`, cookies);
    const second = callback(`?code=c1&state=${state}`, cookies);
    await new Promise((resolve) => setTimeout(resolve, 250));
    fail();
    const [a, b] = await Promise.all([first, second]);

    expect(a.location).toBe(`${ORIGIN}/auth/error?code=callback_failed`);
    expect(b.location).toBe(`${ORIGIN}/auth/error?code=callback_failed`);
    expect(b.writes.has(SESSION_COOKIE)).toBe(false);
    expect(await sessionRecords()).toHaveLength(0);
  });

  it('sends a signed-in vendor to the vendor screens for a callback without a state', async () => {
    const sessionId = await createSession({
      sub: 'user-1',
      orgId: 'org-1',
      orgKind: 'vendor',
      partyId: PARTY,
      roles: [],
      accessToken: 'access-1',
      accessExp: FAR_FUTURE,
    });
    const res = await callback('?code=c1', { [SESSION_COOKIE]: sessionId });
    expect(res.location).toBe(`${ORIGIN}/vendor`);
  });

  it('sends the twin of a staff sign-in to /use-workspace too, with no session', async () => {
    getMe.mockResolvedValue({ organizationId: 'org-1', orgKind: 'staff', roles: [] });
    const { state, binding } = await startLogin('/orders');
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(client.authorizationCodeGrant).mockImplementation(async () => {
      await held;
      return grant();
    });

    const cookies = { [LOGIN_COOKIE]: binding };
    const first = callback(`?code=c1&state=${state}`, cookies);
    const second = callback(`?code=c1&state=${state}`, cookies);
    await new Promise((resolve) => setTimeout(resolve, 250));
    release();
    const [a, b] = await Promise.all([first, second]);

    expect(a.location).toBe(`${ORIGIN}/use-workspace`);
    expect(b.location).toBe(`${ORIGIN}/use-workspace`);
    expect(b.writes.get(SIGNED_IN_COOKIE)).toBe('1');
    expect(b.writes.has(SESSION_COOKIE)).toBe(false);
  });

  it('refuses a callback naming another issuer, even when its state was already redeemed in this browser', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { state, binding } = await startLogin('/orders');
    const done = await callback(`?code=c1&state=${state}`, { [LOGIN_COOKIE]: binding });
    const sessionId = done.writes.get(SESSION_COOKIE) as string;

    const twin = await callback(`?code=c1&state=${state}&iss=https%3A%2F%2Fevil.example`, {
      [LOGIN_COOKIE]: binding,
    });
    const stateless = await callback('?code=c1&iss=https%3A%2F%2Fevil.example', {
      [SESSION_COOKIE]: sessionId,
    });
    const ours = await callback('?code=c1&iss=https%3A%2F%2Fauth.test', {
      [SESSION_COOKIE]: sessionId,
    });

    expect(twin.location).toBe(`${ORIGIN}/auth/error?code=callback_failed`);
    expect(twin.writes.has(SESSION_COOKIE)).toBe(false);
    expect(stateless.location).toBe(`${ORIGIN}/auth/error?code=callback_failed`);
    expect(ours.location).not.toContain('/auth/error');
  });

  it('refuses a state-less callback without iss when the provider promises one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(client.discovery).mockResolvedValue(
      new client.Configuration(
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
      ),
    );
    const res = await callback('?code=c1', {});
    expect(res.location).toBe(`${ORIGIN}/auth/error?code=callback_failed`);
  });

  it('keeps the login cookie on a retryable 503, so the retried callback finishes the sign-in', async () => {
    const { state, binding } = await startLogin('/orders');
    const browser = new Map([[LOGIN_COOKIE, binding]]);
    /** One request from this browser; applies the Set-Cookie changes like a browser would. */
    const send = async () => {
      const jar: Jar = { values: new Map(browser), writes: new Map() };
      const res = await requestJar.run(jar, () =>
        callbackGET(new Request(`http://0.0.0.0:3000/auth/callback?code=c1&state=${state}`)),
      );
      for (const [name, value] of jar.writes) {
        if (value === '') browser.delete(name);
        else browser.set(name, value);
      }
      return res;
    };

    // The login store is down for the claim, then back.
    vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('ECONNRESET'));
    const first = await send();
    expect(first.status).toBe(503);
    expect(browser.get(LOGIN_COOKIE)).toBe(binding);

    const retry = await send();
    expect(retry.status).toBe(303);
    expect(retry.headers.get('location')).toBe(`${ORIGIN}/orders`);
    expect(browser.get(SESSION_COOKIE)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(browser.has(LOGIN_COOKIE)).toBe(false);
  });
});
