// Per-client request limits and the per-company daily upload budget, counted in Valkey (X-S08 8i). Fails open: when
// Valkey is away a request or upload goes ahead, as the portal's login limit does (apps/portal/src/lib/rate-limit.ts).
import { Inject, Injectable, Logger, type OnApplicationShutdown, Optional } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

import type { RequestLimitResult } from '../authz/api-client-directory';
import { CoreConfig } from '../config/config';
import { redisOptionsFromUrl } from '../queue/redis-options';
import {
  RATE_DAY_WINDOW_S,
  RATE_MINUTE_WINDOW_S,
  rateDayKey,
  rateMinuteKey,
  uploadDayKey,
} from './api-clients.constants';

export const LIMITER_REDIS = Symbol('LIMITER_REDIS');

/** INCR and EXPIRE as one step (copied from apps/portal/src/lib/rate-limit.ts). Returns the count and the seconds left. */
const HIT_SCRIPT = `
local n = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return {n, redis.call('TTL', KEYS[1])}
`;

/** Adds ARGV[1] megabytes unless the day's total would pass ARGV[2]; a refused upload is not counted. */
const UPLOAD_SCRIPT = `
local cur = tonumber(redis.call('GET', KEYS[1]) or '0')
local add = tonumber(ARGV[1])
if cur + add > tonumber(ARGV[2]) then
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 0 then ttl = tonumber(ARGV[3]) end
  return {0, ttl}
end
redis.call('INCRBYFLOAT', KEYS[1], ARGV[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[3])
end
return {1, redis.call('TTL', KEYS[1])}
`;

const UNAVAILABLE_LOG_INTERVAL_MS = 60_000;

@Injectable()
export class RequestLimiter implements OnApplicationShutdown {
  private readonly redis: Redis;
  private readonly ownsClient: boolean;
  private readonly logger = new Logger('RequestLimiter');
  /** The last error code logged, so a Valkey that stays down logs once per kind of failure, not on every retry. */
  private lastErrorCode: string | null = null;
  private lastUnavailableLog = 0;

  /** `redis` is injected by tests; otherwise a client is built from CoreConfig.VALKEY_URL. */
  constructor(config: CoreConfig, @Optional() @Inject(LIMITER_REDIS) redis?: Redis) {
    this.ownsClient = redis === undefined;
    this.redis =
      redis ??
      new Redis({
        ...(redisOptionsFromUrl(config.VALKEY_URL) as RedisOptions),
        lazyConnect: true,
        maxRetriesPerRequest: 2,
        connectTimeout: 2_000,
        commandTimeout: 2_000,
        replyMapping: 'legacy',
      });
    if (this.ownsClient) {
      // ioredis emits `error` on every failed connect; with no listener it prints the whole error, which can carry
      // the address. This logs the error code only.
      this.redis.on('error', (error: unknown) => {
        const code =
          (error as { code?: unknown }).code !== undefined
            ? String((error as { code?: unknown }).code)
            : error instanceof Error
              ? error.name
              : 'unknown';
        if (code === this.lastErrorCode) return;
        this.lastErrorCode = code;
        this.logger.warn(`Valkey client for request limits failing (code=${code})`);
      });
      this.redis.on('ready', () => {
        this.lastErrorCode = null;
      });
    }
  }

  async hit(
    tenantId: string,
    apiClientId: string,
    perMinute: number,
    perDay: number,
  ): Promise<RequestLimitResult> {
    try {
      const [n, ttl] = await this.count(rateMinuteKey(tenantId, apiClientId), RATE_MINUTE_WINDOW_S);
      if (n > perMinute) return { allowed: false, retryAfter: Math.max(1, ttl) };
      const [d, dayTtl] = await this.count(rateDayKey(tenantId, apiClientId), RATE_DAY_WINDOW_S);
      if (d > perDay) return { allowed: false, retryAfter: Math.max(1, dayTtl) };
      return { allowed: true };
    } catch (error) {
      this.unavailable(error);
      return { allowed: true };
    }
  }

  async addUpload(
    tenantId: string,
    organizationId: string,
    megabytes: number,
    budgetMbPerDay: number,
  ): Promise<RequestLimitResult> {
    try {
      const [ok, ttl] = (await this.redis.eval(
        UPLOAD_SCRIPT,
        1,
        uploadDayKey(tenantId, organizationId),
        String(megabytes),
        String(budgetMbPerDay),
        String(RATE_DAY_WINDOW_S),
      )) as [number, number];
      return ok === 1 ? { allowed: true } : { allowed: false, retryAfter: Math.max(1, ttl) };
    } catch (error) {
      this.unavailable(error);
      return { allowed: true };
    }
  }

  onApplicationShutdown(): void {
    if (this.ownsClient) this.redis.disconnect();
  }

  private async count(key: string, windowS: number): Promise<[number, number]> {
    return (await this.redis.eval(HIT_SCRIPT, 1, key, String(windowS))) as [number, number];
  }

  /** The error name only, at most once a minute: ioredis errors carry the command arguments. */
  private unavailable(error: unknown): void {
    const now = Date.now();
    if (now - this.lastUnavailableLog < UNAVAILABLE_LOG_INTERVAL_MS) return;
    this.lastUnavailableLog = now;
    const name = error instanceof Error ? error.name : 'error';
    this.logger.warn(`request limits: Valkey unavailable, request allowed (${name})`);
  }
}
