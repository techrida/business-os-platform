import {
  clientIp,
  createLoginRateLimiter,
  LOGIN_RATE_MAX_CLIENTS,
  type RateLimitResult,
} from '@bos/bff-core';

/**
 * Fixed-window rate limit for `/auth/login` (CR-03), kept in this process. A started sign-in no longer stores
 * anything on the server (its state is in a sealed cookie), so the limit only slows a flood of sign-in starts
 * towards the sign-in service; it needs no shared store, and memory is bounded by LOGIN_RATE_MAX_CLIENTS. Each app
 * process counts on its own and a restart starts counting again.
 *
 * Constants, not env vars: `lib/env.ts` owns the env schema. `LOGIN_RATE_LIMIT` and
 * `LOGIN_RATE_WINDOW_S` are the intended names if they ever become configurable.
 */
export const LOGIN_RATE_LIMIT = 20;
export const LOGIN_RATE_WINDOW_S = 60;
export { clientIp };
export type { RateLimitResult };

const limiter = createLoginRateLimiter({
  windowSeconds: LOGIN_RATE_WINDOW_S,
  maxClients: LOGIN_RATE_MAX_CLIENTS,
});

/** Counts this login attempt and says whether it may go ahead. */
export function checkLoginRateLimit(req: Request): Promise<RateLimitResult> {
  return Promise.resolve(limiter.hit(clientIp(req.headers), LOGIN_RATE_LIMIT));
}

/** Tests only: forget every client's count. */
export function __resetLoginRateLimitForTests(): void {
  limiter.reset();
}
