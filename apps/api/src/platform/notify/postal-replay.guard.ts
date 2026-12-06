// Refuses a replayed Postal bounce webhook (notifications-email#2). Postal signs the body only, so a captured request
// verifies again. A first delivery takes a short claim on the exact bytes; only a handled bounce turns it into a mark
// kept for 7 days, so a process that dies mid-bounce lets Postal's retry through once the claim lapses. It fails open: with Valkey away the bounce
// is acted on, because a replay is harmless (bounce.service.ts) and a lost bounce is not. The key has no tenant: one
// Postal server serves the install (like the global sign-out mark).
import { createHash, randomUUID } from 'node:crypto';

import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

import { CoreConfig } from '../config/config';
import { redisOptionsFromUrl } from '../queue/redis-options';

export const POSTAL_REPLAY_TTL_SECONDS = 604_800;
/** How long a claim on bytes being handled lasts; after a crash, Postal's retry is acted on once it lapses. */
export const POSTAL_CLAIM_TTL_SECONDS = 300;
/** Valkey must answer within this, or the bounce goes through (fail open). */
const POSTAL_REPLAY_TIMEOUT_MS = 2_000;

/** `postal-hook:` + sha256 hex of the raw body. Postal signs the body only, so a replay is the same bytes. */
export function postalReplayKey(rawBody: Buffer): string {
  return 'postal-hook:' + createHash('sha256').update(rawBody).digest('hex');
}

/**
 * `first`: act on it, holding `token`. `done`: already handled, answer 204. `busy`: another delivery holds the claim,
 * ask for a retry.
 */
export type PostalClaim = { kind: 'first'; token: string } | { kind: 'busy' } | { kind: 'done' };

export abstract class PostalReplayGuard {
  /** Claims these exact bytes for POSTAL_CLAIM_TTL_SECONDS, unless they are claimed or handled already. */
  abstract claim(rawBody: Buffer): Promise<PostalClaim>;
  /** The bounce was handled: keep the mark for POSTAL_REPLAY_TTL_SECONDS. */
  abstract remember(rawBody: Buffer): Promise<void>;
  /**
   * Drops this delivery's claim, so Postal's retry after a failure is acted on. Only the holder of `token` can: a
   * delivery that outlived its claim never erases a newer claim or a `done` mark.
   */
  abstract forget(rawBody: Buffer, token: string): Promise<void>;
}

/** Deletes the key only while it still holds this delivery's claim. */
const RELEASE_CLAIM = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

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

  async claim(rawBody: Buffer): Promise<PostalClaim> {
    const key = postalReplayKey(rawBody);
    const token = randomUUID();
    try {
      if (
        (await this.redis.set(key, 'pending:' + token, 'EX', POSTAL_CLAIM_TTL_SECONDS, 'NX')) ===
        'OK'
      ) {
        return { kind: 'first', token };
      }
      return (await this.redis.get(key)) === 'done' ? { kind: 'done' } : { kind: 'busy' };
    } catch {
      return { kind: 'first', token };
    }
  }

  async remember(rawBody: Buffer): Promise<void> {
    try {
      await this.redis.set(postalReplayKey(rawBody), 'done', 'EX', POSTAL_REPLAY_TTL_SECONDS);
    } catch {
      // Valkey away: the claim lapses and a replay is acted on again, which is harmless.
    }
  }

  async forget(rawBody: Buffer, token: string): Promise<void> {
    try {
      await this.redis.eval(RELEASE_CLAIM, 1, postalReplayKey(rawBody), 'pending:' + token);
    } catch {
      // Valkey away: the key expires on its own.
    }
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
