// Refuses a replayed Postal bounce webhook (notifications-email#2). Postal signs the body only, so a captured request
// verifies again; the guard remembers the exact bytes for 7 days in Valkey. It fails open: with Valkey away the bounce
// is acted on, because a replay is harmless (bounce.service.ts) and a lost bounce is not. The key has no tenant: one
// Postal server serves the install (like the global sign-out mark).
import { createHash } from 'node:crypto';

import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

import { CoreConfig } from '../config/config';
import { redisOptionsFromUrl } from '../queue/redis-options';

export const POSTAL_REPLAY_TTL_SECONDS = 604_800;
/** Valkey must answer within this, or the bounce goes through (fail open). */
const POSTAL_REPLAY_TIMEOUT_MS = 2_000;

/** `postal-hook:` + sha256 hex of the raw body. Postal signs the body only, so a replay is the same bytes. */
export function postalReplayKey(rawBody: Buffer): string {
  return 'postal-hook:' + createHash('sha256').update(rawBody).digest('hex');
}

export abstract class PostalReplayGuard {
  /** True the first time these exact bytes arrive (within the TTL). */
  abstract firstSeen(rawBody: Buffer): Promise<boolean>;
  /** Forgets the bytes, so Postal's retry after a failure is acted on. */
  abstract forget(rawBody: Buffer): Promise<void>;
}

@Injectable()
export class ValkeyPostalReplayGuard extends PostalReplayGuard implements OnApplicationShutdown {
  private readonly redis: Redis;
  private readonly logger = new Logger('PostalReplayGuard');
  /** The last error code logged, so a Valkey that stays down logs once per kind of failure. */
  private lastErrorCode: string | null = null;

  constructor(config: CoreConfig) {
    super();
    // lazyConnect: building the module must not need Valkey. replyMapping 'legacy' keeps the v5 reply shapes on the
    // RESP3 wire (see ValkeyLinkStore).
    this.redis = new Redis({
      ...(redisOptionsFromUrl(config.VALKEY_URL) as RedisOptions),
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: POSTAL_REPLAY_TIMEOUT_MS,
      commandTimeout: POSTAL_REPLAY_TIMEOUT_MS,
      replyMapping: 'legacy',
    });
    // With no listener ioredis prints the whole error, which can carry the address; this logs the code only.
    this.redis.on('error', (error: unknown) => {
      const code =
        (error as { code?: unknown }).code !== undefined
          ? String((error as { code?: unknown }).code)
          : error instanceof Error
            ? error.name
            : 'unknown';
      if (code === this.lastErrorCode) return;
      this.lastErrorCode = code;
      this.logger.warn(`Valkey client for the Postal replay guard failing (code=${code})`);
    });
    this.redis.on('ready', () => {
      this.lastErrorCode = null;
    });
  }

  async firstSeen(rawBody: Buffer): Promise<boolean> {
    try {
      const reply = await this.redis.set(
        postalReplayKey(rawBody),
        '1',
        'EX',
        POSTAL_REPLAY_TTL_SECONDS,
        'NX',
      );
      return reply === 'OK';
    } catch {
      return true;
    }
  }

  async forget(rawBody: Buffer): Promise<void> {
    try {
      await this.redis.del(postalReplayKey(rawBody));
    } catch {
      // Valkey away: the key expires on its own.
    }
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
