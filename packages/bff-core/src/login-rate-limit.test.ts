import { describe, expect, it } from 'vitest';

import { clientIp, createLoginRateLimiter } from './login-rate-limit';

describe('createLoginRateLimiter', () => {
  it('allows the limit, then refuses with the seconds left', () => {
    let clock = 1_700_000_000_000;
    const limiter = createLoginRateLimiter({ windowSeconds: 60, maxClients: 10, now: () => clock });
    for (let i = 1; i <= 20; i++) {
      expect(limiter.hit('a', 20), `hit ${i}`).toEqual({ allowed: true });
      expect(limiter.hit('b', 20)).toEqual({ allowed: true });
    }
    expect(limiter.hit('a', 20)).toEqual({ allowed: false, retryAfter: 60 });
    clock += 30_000;
    expect(limiter.hit('a', 20)).toEqual({ allowed: false, retryAfter: 30 });
    clock += 30_000;
    expect(limiter.hit('a', 20)).toEqual({ allowed: true });
    expect(limiter.hit('b', 20)).toEqual({ allowed: true });
  });

  it('never tracks more than maxClients', () => {
    let clock = 1_700_000_000_000;
    const limiter = createLoginRateLimiter({ windowSeconds: 60, maxClients: 3, now: () => clock });
    for (const client of ['a', 'b', 'c', 'd']) limiter.hit(client, 20);
    // `a` was dropped for `d`, so its count starts again: had it been kept, the 20th hit would be its 21st.
    for (let i = 1; i <= 20; i++)
      expect(limiter.hit('a', 20), `hit ${i}`).toEqual({ allowed: true });

    // With every window over, a new client drops the finished ones first.
    clock += 61_000;
    for (const client of ['e', 'f', 'g']) limiter.hit(client, 1);
    // A tracked client is refused its second hit under a limit of 1; all three are still tracked.
    for (const client of ['e', 'f', 'g']) {
      expect(limiter.hit(client, 1), client).toMatchObject({ allowed: false });
    }
  });
});

describe('clientIp', () => {
  // Moved from both apps' rate-limit tests, names and cases kept.
  it.each([
    [{ 'x-forwarded-for': '203.0.113.7' }, '203.0.113.7'],
    [{ 'x-forwarded-for': '198.51.100.99, 203.0.113.7' }, '203.0.113.7'],
    [{ 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 203.0.113.7' }, '203.0.113.7'],
    [{ 'x-forwarded-for': ' 10.0.0.1 , 203.0.113.7 ' }, '203.0.113.7'],
    [{ 'x-forwarded-for': '2001:db8::1' }, '2001:db8::1'],
    [{ 'x-real-ip': '198.51.100.1' }, '198.51.100.1'],
    [{ 'x-forwarded-for': 'garbage', 'x-real-ip': '198.51.100.1' }, '198.51.100.1'],
    // A garbage rightmost entry never promotes a visitor-chosen leftmost one.
    [{ 'x-forwarded-for': '198.51.100.99, garbage' }, 'unknown'],
    [{ 'x-forwarded-for': '198.51.100.99, ' }, 'unknown'],
    [{ 'x-forwarded-for': '198.51.100.99, garbage', 'x-real-ip': '203.0.113.9' }, '203.0.113.9'],
    [{ 'x-forwarded-for': 'a'.repeat(500) }, 'unknown'],
    [{ 'x-forwarded-for': '1.2.3.4:5/../x' }, 'unknown'],
    [{}, 'unknown'],
  ])('%j -> %s', (headers, expected) => {
    expect(clientIp(new Headers(headers))).toBe(expected);
  });
});
