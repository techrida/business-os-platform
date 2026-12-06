import {
  clientIp,
  createLoginRateLimiter,
  LOGIN_RATE_MAX_CLIENTS,
  type RateLimitResult,
} from '@bos/bff-core';

import { getEnv } from './env';

/**
 * Fixed-window rate limit for `/auth/login` (CR-03), kept in this process. A started sign-in no longer stores
 * anything on the server (its state is in a sealed cookie), so the limit only slows a flood of sign-in starts
 * towards the sign-in service; it needs no shared store, and memory is bounded by LOGIN_RATE_MAX_CLIENTS. Each app
 * process counts on its own and a restart starts counting again. The dev override BOS_DEV_LOGIN_RATE_LIMIT (owned
 * and validated by `lib/env.ts`) only raises the limit on a `localhost` host.
 *
 * Production is fixed at `LOGIN_RATE_LIMIT` and `LOGIN_RATE_WINDOW_S`. The one exception is the dev
 * override `BOS_DEV_LOGIN_RATE_LIMIT` (owned and validated by `lib/env.ts`): all local traffic shares
 * one Caddy client IP, so a persona e2e run would trip 20 per minute. `getEnv()` accepts it only
 * when `WORKSPACE_PUBLIC_URL` is `localhost` or `*.localhost`, and only 21 to 10000, so it can
 * raise the limit but never lower it, and a production host fails env validation if it is set.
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
  return Promise.resolve(
    limiter.hit(clientIp(req.headers), getEnv().BOS_DEV_LOGIN_RATE_LIMIT ?? LOGIN_RATE_LIMIT),
  );
}

/** Tests only: forget every client's count. */
export function __resetLoginRateLimitForTests(): void {
  limiter.reset();
}
