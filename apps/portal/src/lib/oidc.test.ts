import { createRequire } from 'node:module';

import type { Redis } from 'ioredis';
import * as client from 'openid-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Keyring, loginCookieAad, openLoginCookie, sealLoginCookie } from '@bos/bff-core';

import { ApiError, checkSignIn } from './api';
import { __resetEnvForTests, getEnv } from './env';
import {
  __resetOidcForTests,
  beginLogin,
  completeLogin,
  endSessionUrl,
  IdleSignInError,
  LOGIN_COOKIE,
  LOGIN_COOKIE_MAX_AGE,
  LoginBindingError,
  SIGNED_IN_COOKIE,
  SIGNED_OUT_COOKIE,
  SIGNED_OUT_COOKIE_MAX_AGE,
  SignInRejectedError,
} from './oidc';
import { __setRedisForTests } from './session';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  checkSignIn: vi.fn(),
}));
vi.mock('openid-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('openid-client')>();
  return {
    ...actual,
    discovery: vi.fn(),
    authorizationCodeGrant: vi.fn(),
  };
});

const RedisMock = createRequire(import.meta.url)('ioredis-mock') as new () => Redis;

const ENV = {
  OIDC_ISSUER: 'https://auth.test',
  OIDC_CLIENT_ID: 'client-123',
  OIDC_CLIENT_SECRET: 'client-secret-7Hq2',
  OIDC_REDIRECT_URI: 'https://portal.test/auth/callback',
  OIDC_AUDIENCE: 'proj-42',
  PORTAL_PUBLIC_URL: 'https://portal.test',
  API_INTERNAL_URL: 'http://api:3001',
  VALKEY_URL: 'redis://valkey.test:6379',
  SESSION_ENC_KEY: Buffer.alloc(32, 3).toString('base64'),
};

const T0 = Date.UTC(2026, 10, 8, 12, 0, 0);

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

function grantResult(fields: {
  access_token: string;
  id_token?: string;
  expiresIn?: number;
  sub?: string;
  authTime?: number | null;
}): GrantResult {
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
  } as unknown as GrantResult;
}

let redis: Redis;

function ring(): Keyring {
  const env = getEnv();
  return {
    currentId: env.SESSION_ENC_KEY_ID,
    keys: new Map([[env.SESSION_ENC_KEY_ID, Buffer.from(env.SESSION_ENC_KEY, 'base64')]]),
  };
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
const callbackFor = (state: string) =>
  new URL(`https://portal.test/auth/callback?code=abc&state=${state}`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  __resetEnvForTests();
  __resetOidcForTests();
  redis = new RedisMock();
  await redis.flushall();
  __setRedisForTests(redis);
  vi.mocked(client.discovery).mockReset().mockResolvedValue(config);
  vi.mocked(client.authorizationCodeGrant).mockReset();
  vi.mocked(checkSignIn).mockReset().mockResolvedValue({ result: 'fresh' });
});

afterEach(() => {
  __setRedisForTests(undefined);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('portal OIDC wiring', () => {
  it('uses portal-specific __Host- cookie names and lifetimes', () => {
    expect(LOGIN_COOKIE).toBe('__Host-bos_portal_login');
    expect(LOGIN_COOKIE_MAX_AGE).toBe(600);
    expect(SIGNED_OUT_COOKIE).toBe('__Host-bos_portal_signed_out');
    expect(SIGNED_OUT_COOKIE_MAX_AGE).toBe(2_592_000);
    expect(SIGNED_IN_COOKIE).toBe('__Host-bos_portal_signed_in');
  });

  it('seals login state under pt:login, rejects workspace AAD, and claims under pt:oidc:redeem:', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/contracts' });
    const state = url.searchParams.get('state') ?? '';
    const entries = openLoginCookie(binding, 'pt:login', ring(), nowSeconds());
    expect(entries).toEqual([expect.objectContaining({ state, returnTo: '/contracts' })]);

    const workspaceCookie = sealLoginCookie(entries, loginCookieAad('workspace'), ring());
    await expect(completeLogin(callbackFor(state), workspaceCookie)).rejects.toBeInstanceOf(
      LoginBindingError,
    );

    vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce(
      grantResult({ access_token: 'at', id_token: 'idt', expiresIn: 300, sub: 'u' }),
    );
    await expect(completeLogin(callbackFor(state), binding)).resolves.toMatchObject({
      sub: 'u',
      returnTo: '/contracts',
    });
    expect(await redis.exists(`pt:oidc:redeem:${state}`)).toBe(1);
    expect(checkSignIn).toHaveBeenCalledTimes(1);
  });

  it('builds endSessionUrl with PORTAL_PUBLIC_URL as post_logout_redirect_uri', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.test///');
    __resetEnvForTests();
    const url = await endSessionUrl({ idTokenHint: 'id-tok' });
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://portal.test/');
    expect(url.searchParams.get('id_token_hint')).toBe('id-tok');
  });

  it('wires BOS_DEV_TOOLS to devAccountSwitch', async () => {
    vi.stubEnv('BOS_DEV_TOOLS', '1');
    const on = await beginLogin({ prompt: 'login', returnTo: '/', devAccountSwitch: true });
    const stateOn = on.url.searchParams.get('state') ?? '';
    expect(openLoginCookie(on.binding, 'pt:login', ring(), nowSeconds())).toEqual([
      expect.objectContaining({ state: stateOn, devAccountSwitch: true }),
    ]);
    vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce(
      grantResult({
        access_token: 'at',
        id_token: 'idt',
        expiresIn: 300,
        sub: 'u',
        authTime: null,
      }),
    );
    await expect(completeLogin(callbackFor(stateOn), on.binding)).resolves.toMatchObject({
      sub: 'u',
    });
    expect(checkSignIn).not.toHaveBeenCalled();

    vi.stubEnv('BOS_DEV_TOOLS', '0');
    const off = await beginLogin({ prompt: 'login', returnTo: '/', devAccountSwitch: true });
    const stateOff = off.url.searchParams.get('state') ?? '';
    vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce(
      grantResult({
        access_token: 'at',
        id_token: 'idt',
        expiresIn: 300,
        sub: 'u',
        authTime: null,
      }),
    );
    await expect(completeLogin(callbackFor(stateOff), off.binding)).rejects.toBeInstanceOf(
      IdleSignInError,
    );
  });

  it('wires portal ApiError into checkSignIn tenancy refusal detection', async () => {
    const { url, binding } = await beginLogin({ returnTo: '/' });
    const state = url.searchParams.get('state') ?? '';
    vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce(
      grantResult({ access_token: 'at', id_token: 'idt', expiresIn: 300, sub: 'u' }),
    );
    vi.mocked(checkSignIn).mockRejectedValueOnce(
      new ApiError(403, 'forbidden', {
        error: {
          code: 'forbidden',
          reason: 'tenant_suspended',
          message: 'no',
          correlationId: 'c1',
        },
      }),
    );
    await expect(completeLogin(callbackFor(state), binding)).rejects.toBeInstanceOf(
      SignInRejectedError,
    );
  });
});
