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
  void o;
  throw new Error('not implemented');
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
  void headers;
  throw new Error('not implemented');
}
