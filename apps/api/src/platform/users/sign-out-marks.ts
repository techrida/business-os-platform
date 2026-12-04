// Ends every workspace and portal session of a person (PROD-U37). The two BFFs hold the sessions in Valkey and compare
// each one with the person's sign-out mark on every read (`signOutMarkKey` in @bos/contracts); writing a new mark ends
// all sessions that started before it. Access tokens never leave the BFFs, so ending the BFF session ends the access.
import { randomUUID } from 'node:crypto';

import { signOutMarkKey } from '@bos/contracts';
import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

import { AppConfig } from '../config/config';
import { redisOptionsFromUrl } from '../queue/redis-options';

/** How long one sign-out may wait to connect, and for its answer. */
export const SIGN_OUT_TIMEOUT_MS = 2_000;

export abstract class SignOutMarks {
  /** Signs the person out of every workspace and portal session they hold now. Throws when Valkey does not confirm. */
  abstract signOutEverywhere(zitadelUserId: string): Promise<void>;
}

@Injectable()
export class ValkeySignOutMarks extends SignOutMarks implements OnApplicationShutdown {
  private readonly redis: Redis;

  constructor(config: AppConfig) {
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
  }

  async signOutEverywhere(zitadelUserId: string): Promise<void> {
    // No TTL: the mark must outlive every session it ends, and a lost mark only ends more sessions (see the key's docs).
    await this.redis.set(signOutMarkKey(zitadelUserId), randomUUID());
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
