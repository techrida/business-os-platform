// Ends every workspace and portal session of a person (PROD-U37). The two BFFs hold the sessions in Valkey and compare
// each one with the person's sign-out mark on every read (`signOutMarkKey` in @bos/contracts); writing a new mark ends
// all sessions that started before it. Access tokens never leave the BFFs, so ending the BFF session ends the access.
import { randomUUID } from 'node:crypto';

import { signOutMarkKey } from '@bos/contracts';
import {
  Injectable,
  Logger,
  type OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

import { CoreConfig } from '../config/config';
import { redisOptionsFromUrl } from '../queue/redis-options';

/** How long one sign-out may wait to connect, and for its answer. */
export const SIGN_OUT_TIMEOUT_MS = 2_000;

export abstract class SignOutMarks {
  /** Signs the person out of every workspace and portal session they hold now. Throws when Valkey does not confirm. */
  abstract signOutEverywhere(zitadelUserId: string): Promise<void>;
}

/**
 * Signs the person out everywhere before they are reopened (unlock, reactivate, a resolved identity review, a portal
 * colleague enabled), so no session from before they were shut out comes back with them, even when the sign-out at
 * shut-out time failed. Throws 503 when it fails: the caller has changed nothing yet, and a retry does it again.
 */
export async function signOutBeforeReopen(
  signOuts: SignOutMarks,
  zitadelUserId: string,
): Promise<void> {
  try {
    await signOuts.signOutEverywhere(zitadelUserId);
  } catch {
    throw new ServiceUnavailableException(
      'Their old sessions could not be ended, so they were not reopened. Try again.',
    );
  }
}

/**
 * Signs the person out everywhere once their access is already gone (the row is closed, so the API refuses them), so an
 * open browser lands on sign-in instead of a page refused piece by piece. Best effort: a failure is logged, never
 * thrown.
 */
export async function signOutAfterClose(
  signOuts: SignOutMarks,
  zitadelUserId: string,
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  try {
    await signOuts.signOutEverywhere(zitadelUserId);
  } catch {
    logger.warn('Ending the sessions of a person whose access was removed failed');
  }
}

@Injectable()
export class ValkeySignOutMarks extends SignOutMarks implements OnApplicationShutdown {
  private readonly redis: Redis;
  private readonly logger = new Logger('SignOutMarks');
  /** The last error code logged, so a Valkey that stays down logs once per kind of failure, not on every retry. */
  private lastErrorCode: string | null = null;

  constructor(config: CoreConfig) {
    super();
    // lazyConnect: building the module must not need Valkey. The SET is safe to resend after a reconnect (any new value
    // signs the same sessions out), so the offline queue stays on.
    // replyMapping 'legacy' keeps the v5 reply shapes on the RESP3 wire (see ValkeyLinkStore).
    this.redis = new Redis({
      ...(redisOptionsFromUrl(config.VALKEY_URL) as RedisOptions),
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: SIGN_OUT_TIMEOUT_MS,
      commandTimeout: SIGN_OUT_TIMEOUT_MS,
      replyMapping: 'legacy',
    });
    // ioredis emits `error` on every failed connect and reconnect. With no listener it prints the whole error, which can
    // carry the address; this logs the error code only.
    this.redis.on('error', (error: unknown) => {
      const code =
        (error as { code?: unknown }).code !== undefined
          ? String((error as { code?: unknown }).code)
          : error instanceof Error
            ? error.name
            : 'unknown';
      if (code === this.lastErrorCode) return;
      this.lastErrorCode = code;
      this.logger.warn(`Valkey client for sign-out marks failing (code=${code})`);
    });
    this.redis.on('ready', () => {
      this.lastErrorCode = null;
    });
  }

  async signOutEverywhere(zitadelUserId: string): Promise<void> {
    // No TTL: the mark must outlive every session it ends, and a lost mark only ends more sessions (see the key's docs).
    await this.redis.set(signOutMarkKey(zitadelUserId), randomUUID());
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
