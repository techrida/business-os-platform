import { isIP } from 'node:net';

import { getOidcRedis } from './oidc';

// Copied from apps/workspace/src/lib/rate-limit.ts (dedupe later).

/**
 * Fixed-window rate limit for `/auth/login` (CR-03).
 *
 * Every login stores about 2.3 KB of OIDC state in Valkey for 10 minutes. That state lives on its
 * own server (`valkey-oidc`, 32 MB, `volatile-ttl`), so unlimited anonymous logins can fill only
 * that one and never the memory sessions need. This caps logins per client IP. The counter lives
 * on the same server: if the limiter used the session Valkey, an outage there would switch it off
 * (it fails open) while `valkey-oidc` could still be filled. The counter costs one small key per
 * IP per window, and `volatile-ttl` evicts only keys that have a TTL, which `HIT_SCRIPT` always
 * sets.
 *
 * Constants, not env vars: `lib/env.ts` owns the env schema. `LOGIN_RATE_LIMIT` and
 * `LOGIN_RATE_WINDOW_S` are the intended names if they ever become configurable.
 */
export const LOGIN_RATE_LIMIT = 20;
export const LOGIN_RATE_WINDOW_S = 60;

const loginKey = (ip: string) => `pt:rl:login:${ip}`;

/**
 * INCR and EXPIRE as one step, so a crash between them cannot leave a counter without an expiry
 * (and so `volatile-ttl` can always evict it).
 * The TTL check (not `n == 1`) also repairs a key that lost its expiry some other way, which
 * would otherwise block that IP forever. Returns the count and the seconds left in the window.
 */
const HIT_SCRIPT = `
local n = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return {n, redis.call('TTL', KEYS[1])}
`;

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfter: number };

/**
 * The client IP: the rightmost entry of `X-Forwarded-For`, else `X-Real-IP`, else `'unknown'`.
 *
 * Caddy is the one hop in front of this app (compose.prod.yaml publishes no port but Caddy's), and
 * it sends `X-Forwarded-For` as exactly `{client_ip}`: the peer address, or, from a peer listed in
 * `CADDY_TRUSTED_PROXIES`, the first untrusted address read right to left (`trusted_proxies_strict`).
 * Reading the rightmost entry is the same rule as the API's Express `trust proxy = 1`: trust only
 * the hop that Caddy wrote. If a longer list ever reaches this app, the leftmost entries are
 * whatever the visitor sent and are ignored. Anything that is not a literal IP is ignored, which
 * also bounds the key length; a bad rightmost entry is never replaced by an earlier one, since that
 * would hand the choice back to the visitor. In dev, `next dev` on :3000 is also reachable
 * directly, so there the header is spoofable.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
  if (forwarded && isIP(forwarded)) return forwarded;
  const real = headers.get('x-real-ip')?.trim();
  if (real && isIP(real)) return real;
  return 'unknown';
}

/**
 * Counts this login attempt and says whether it may go ahead.
 *
 * Fails OPEN on Valkey errors: this guard exists to protect `valkey-oidc`, and when that server is
 * down or full the login cannot store its OIDC state anyway, so blocking adds nothing but a second
 * outage mode. The warning carries only the error name, never the error itself: ioredis errors
 * hold the command arguments.
 */
export async function checkLoginRateLimit(req: Request): Promise<RateLimitResult> {
  const key = loginKey(clientIp(req.headers));
  let count: number;
  let ttl: number;
  try {
    const reply = (await getOidcRedis().eval(HIT_SCRIPT, 1, key, String(LOGIN_RATE_WINDOW_S))) as [
      number,
      number,
    ];
    [count, ttl] = reply;
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'auth.login_rate_limit_unavailable',
        error: err instanceof Error ? err.name : typeof err,
      }),
    );
    return { allowed: true };
  }
  if (count <= LOGIN_RATE_LIMIT) return { allowed: true };
  const retryAfter = Number.isInteger(ttl) && ttl >= 1 ? ttl : LOGIN_RATE_WINDOW_S;
  return { allowed: false, retryAfter };
}
