import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

import { Redis } from 'ioredis';
import * as client from 'openid-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { openLoginCookie } from '@bos/bff-core';

import { __resetEnvForTests } from './env';
import {
  __resetOidcForTests,
  awaitLoginOutcome,
  beginLogin,
  completeLogin,
  LoginBindingError,
  LoginStateExpiredError,
  settleLogin,
} from './oidc';
import { __setRedisForTests } from './session';

/**
 * The login-state claim against a real Valkey (the image pinned in infra/compose): the `SET NX` claim must let
 * exactly one of many parallel callbacks redeem a state, and leave the others a marker they can wait on.
 * Only a real server proves the claim and its replies under parallel connections.
 *
 * Needs Docker, or BOS_TEST_VALKEY_URL pointing at a disposable server. Without either the suite is skipped.
 */

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('./api', () => ({ checkSignIn: vi.fn().mockResolvedValue({ result: 'fresh' }) }));
vi.mock('openid-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('openid-client')>();
  return { ...actual, discovery: vi.fn(), authorizationCodeGrant: vi.fn() };
});

const VALKEY_IMAGE =
  'valkey/valkey:9.1-alpine@sha256:bf09d58e96d6b4524a15396b65b242bbe18beebbcc15a04d8ee75ddac62fae0b';

const presetUrl = process.env.BOS_TEST_VALKEY_URL;
const dockerUp = !presetUrl && spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const enabled = Boolean(presetUrl) || dockerUp;
if (!enabled) console.warn('oidc.valkey.test: no Docker and no BOS_TEST_VALKEY_URL; skipped');

const ENV = {
  OIDC_ISSUER: 'https://auth.test',
  OIDC_CLIENT_ID: 'client-123',
  OIDC_CLIENT_SECRET: 'client-secret',
  OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
  OIDC_AUDIENCE: 'proj-42',
  WORKSPACE_PUBLIC_URL: 'https://app.test',
  API_INTERNAL_URL: 'http://api:3001',
  VALKEY_URL: 'redis://valkey.test:6379',
  SESSION_ENC_KEY: Buffer.alloc(32, 3).toString('base64'),
};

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

let containerName: string | undefined;
let url = presetUrl ?? '';
/** One client per simulated app process, so the callbacks reach Valkey on separate connections. */
let clients: Redis[] = [];

beforeAll(async () => {
  if (!enabled) return;
  if (!presetUrl) {
    containerName = `bos-ws-oidc-test-${randomBytes(4).toString('hex')}`;
    execFileSync('docker', [
      'run',
      '--rm',
      '-d',
      '--name',
      containerName,
      '-p',
      '127.0.0.1::6379',
      VALKEY_IMAGE,
    ]);
    const mapped = execFileSync('docker', ['port', containerName, '6379/tcp'], {
      encoding: 'utf8',
    });
    url = `redis://127.0.0.1:${/:(\d+)\s*$/m.exec(mapped)?.[1]}`;
  }
  const probe = new Redis(url, { maxRetriesPerRequest: 3 });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await probe.ping()) === 'PONG') break;
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  probe.disconnect();
}, 60_000);

afterAll(() => {
  if (containerName) spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
});

beforeEach(() => {
  if (!enabled) return;
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  __resetEnvForTests();
  __resetOidcForTests();
  clients = Array.from({ length: 8 }, () => new Redis(url));
  __setRedisForTests(clients[0]);
  vi.mocked(client.discovery).mockReset().mockResolvedValue(config);
  vi.mocked(client.authorizationCodeGrant)
    .mockReset()
    .mockResolvedValue({
      access_token: 'at',
      id_token: 'idt',
      token_type: 'bearer',
      expiresIn: () => 300,
      claims: () => ({ sub: 'u', auth_time: Math.floor(Date.now() / 1000) }),
    } as unknown as Awaited<ReturnType<typeof client.authorizationCodeGrant>>);
});

afterEach(() => {
  __setRedisForTests(undefined);
  for (const c of clients) c.disconnect();
  vi.unstubAllEnvs();
});

describe.skipIf(!enabled)('login-state claim on a real Valkey', () => {
  it('lets exactly one of eight parallel callbacks redeem a state; the rest wait for its outcome', async () => {
    const { url: authUrl, binding } = await beginLogin({ returnTo: '/orders' });
    const state = authUrl.searchParams.get('state') as string;
    const callback = new URL(`https://app.test/auth/callback?code=abc&state=${state}`);

    // Each callback picks its own connection, as eight app processes would.
    const results = await Promise.allSettled(
      clients.map((c) => {
        __setRedisForTests(c);
        return completeLogin(callback, binding);
      }),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((r) => r.status === 'rejected')) {
      expect(r.reason).toBeInstanceOf(LoginStateExpiredError);
    }
    expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);

    // The in-progress marker has its own short TTL, not the ten-minute login one.
    const probe = clients[1] as Redis;
    // It carries the hash of the sign-in's binding, so a twin with another cookie is refused without waiting.
    const ring = {
      currentId: 'k1',
      keys: new Map([['k1', Buffer.from(ENV.SESSION_ENC_KEY, 'base64')]]),
    };
    const entry = openLoginCookie(binding, 'ws:login', ring, Math.floor(Date.now() / 1000)).find(
      (e) => e.state === state,
    );
    expect(await probe.get(`ws:oidc:redeem:${state}`)).toBe(
      `redeeming:${createHash('sha256')
        .update(entry?.b ?? '')
        .digest('hex')}`,
    );
    expect(await probe.ttl(`ws:oidc:redeem:${state}`)).toBeLessThanOrEqual(45);

    __setRedisForTests(probe);
    const twin = awaitLoginOutcome(state, binding);
    await settleLogin(state, binding, { signedIn: true, location: '/orders' });
    expect(await twin).toEqual({ signedIn: true, location: '/orders' });
  });

  it('answers an unknown state at once, with no marker left behind', async () => {
    const state = randomBytes(32).toString('base64url');
    await expect(
      completeLogin(new URL(`https://app.test/auth/callback?code=abc&state=${state}`), 'b'),
    ).rejects.toBeInstanceOf(LoginBindingError);
    expect(await (clients[0] as Redis).exists(`ws:oidc:redeem:${state}`)).toBe(0);
    expect(await awaitLoginOutcome(state, 'b'.repeat(43))).toBeNull();
  });
});
