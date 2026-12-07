import { beforeEach, describe, expect, it } from 'vitest';

import {
  __resetLoginRateLimitForTests,
  checkLoginRateLimit,
  LOGIN_RATE_LIMIT,
  LOGIN_RATE_WINDOW_S,
} from './rate-limit';

const req = (ip: string) =>
  new Request('https://portal.test/auth/login', { headers: { 'x-forwarded-for': ip } });

beforeEach(() => {
  __resetLoginRateLimitForTests();
});

describe('checkLoginRateLimit', () => {
  it('counts per client in the process, with the dev override', async () => {
    // The portal has no dev override: the limit is LOGIN_RATE_LIMIT.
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
  });
});
