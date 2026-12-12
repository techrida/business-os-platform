import { isIP } from 'node:net';

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfter: number };

/** Clients one process tracks at once; past this, finished windows are dropped first, then the oldest client. */
export const LOGIN_RATE_MAX_CLIENTS = 10_000;

export interface LoginRateLimiter {
  /** Counts one attempt by `client` and says whether it may go ahead under `limit` per window. */
  hit(client: string, limit: number): RateLimitResult;
  /** Tests only. */
  reset(): void;
}

/**
 * A fixed-window counter per client, kept in this process. Memory is bounded by `maxClients`: a new client past it
 * first drops every client whose window is over, then the client tracked longest.
 */
export function createLoginRateLimiter(o: {
  windowSeconds: number;
  maxClients: number;
  /** Milliseconds, like Date.now; tests pass a fake clock. */
  now?: () => number;
}): LoginRateLimiter {
  const map = new Map<string, { count: number; windowEnds: number }>();
  return {
    hit(client, limit) {
      const now = Math.floor((o.now ?? Date.now)() / 1000);
      let entry = map.get(client);
      if (entry && entry.windowEnds <= now) {
        map.delete(client);
        entry = undefined;
      }
      if (entry === undefined) {
        if (map.size >= o.maxClients) {
          for (const [key, value] of map) if (value.windowEnds <= now) map.delete(key);
          if (map.size >= o.maxClients) {
            const oldest = map.keys().next().value;
            if (oldest !== undefined) map.delete(oldest);
          }
        }
        entry = { count: 0, windowEnds: now + o.windowSeconds };
        map.set(client, entry);
      }
      entry.count += 1;
      if (entry.count <= limit) return { allowed: true };
      return { allowed: false, retryAfter: Math.max(1, entry.windowEnds - now) };
    },
    reset() {
      map.clear();
    },
  };
}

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
