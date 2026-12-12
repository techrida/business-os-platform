import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetEnvForTests } from './env';
import {
  __resetLoginRateLimitForTests,
  checkLoginRateLimit,
  LOGIN_RATE_LIMIT,
  LOGIN_RATE_WINDOW_S,
} from './rate-limit';

/** The env the limiter reads through `getEnv()`: the real schema, so the override is validated too. */
const ENV = {
  OIDC_ISSUER: 'https://auth.localhost',
  OIDC_CLIENT_ID: 'client-123',
  OIDC_CLIENT_SECRET: 'client-secret',
  OIDC_REDIRECT_URI: 'https://app.localhost/auth/callback',
  OIDC_AUDIENCE: 'project-1',
  WORKSPACE_PUBLIC_URL: 'https://app.localhost',
  API_INTERNAL_URL: 'http://api:3001',
  VALKEY_URL: 'redis://:pw@valkey:6379',
  SESSION_ENC_KEY: Buffer.alloc(32, 7).toString('base64'),
};

const req = (ip: string) =>
  new Request('https://app.localhost/auth/login', { headers: { 'x-forwarded-for': ip } });

beforeEach(() => {
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
  vi.stubEnv('BOS_DEV_LOGIN_RATE_LIMIT', undefined);
  __resetEnvForTests();
  __resetLoginRateLimitForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  __resetEnvForTests();
});

describe('checkLoginRateLimit', () => {
  it('counts per client in the process, with the dev override', async () => {
    expect(LOGIN_RATE_LIMIT).toBe(20);
    expect(LOGIN_RATE_WINDOW_S).toBe(60);
    for (let i = 1; i <= 20; i++) {
      expect(await checkLoginRateLimit(req('203.0.113.7')), `login ${i}`).toEqual({
        allowed: true,
      });
    }
    expect(await checkLoginRateLimit(req('203.0.113.7'))).toEqual({
      allowed: false,
      retryAfter: 60,
    });
    expect(await checkLoginRateLimit(req('198.51.100.1'))).toEqual({ allowed: true });

    vi.stubEnv('BOS_DEV_LOGIN_RATE_LIMIT', '50');
    __resetEnvForTests();
    __resetLoginRateLimitForTests();
    for (let i = 1; i <= 50; i++) {
      expect(await checkLoginRateLimit(req('203.0.113.7')), `login ${i}`).toEqual({
        allowed: true,
      });
    }
    expect(await checkLoginRateLimit(req('203.0.113.7'))).toEqual({
      allowed: false,
      retryAfter: 60,
    });
  });
});
