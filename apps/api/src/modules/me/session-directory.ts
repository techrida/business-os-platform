import { sessionIndexKey, sessionRevokeKey, type SignInApp } from '@bos/contracts';
import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

import { CoreConfig } from '../../platform/config/config';
import { redisOptionsFromUrl } from '../../platform/queue/redis-options';

/** How long a session-directory command may wait to connect, and for its answer. */
export const SESSION_DIRECTORY_TIMEOUT_MS = 2_000;

/** One live entry of the person's index set. */
export interface IndexedSession {
  app: SignInApp;
  ref: string;
  /** The index member as stored, `<app>:<ref>`. */
  member: string;
}

export abstract class SessionDirectory {
  /** The person's index entries whose session key still exists, in index order. Stale entries are removed. */
  abstract liveSessions(zitadelUserId: string): Promise<IndexedSession[]>;
  /** Seconds the session key has left; 0 when the key is gone or has no expiry. */
  abstract secondsLeft(session: IndexedSession): Promise<number>;
  /** Writes the revoke key (value: ISO time now, expiry: `seconds`) and removes the entry from the index set. */
  abstract revoke(zitadelUserId: string, session: IndexedSession, seconds: number): Promise<void>;
}

const keyOf = (session: IndexedSession): string =>
  `${session.app === 'workspace' ? 'ws' : 'pt'}:sess:${session.ref}`;

@Injectable()
export class ValkeySessionDirectory extends SessionDirectory implements OnApplicationShutdown {
  private readonly redis: Redis;
  private readonly logger = new Logger('SessionDirectory');
  private lastErrorCode: string | null = null;

  constructor(config: CoreConfig) {
    super();
    this.redis = new Redis({
      ...(redisOptionsFromUrl(config.VALKEY_URL) as RedisOptions),
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: SESSION_DIRECTORY_TIMEOUT_MS,
      commandTimeout: SESSION_DIRECTORY_TIMEOUT_MS,
      replyMapping: 'legacy',
    });
    this.redis.on('error', (error: unknown) => {
      const code =
        (error as { code?: unknown }).code !== undefined
          ? String((error as { code?: unknown }).code)
          : error instanceof Error
            ? error.name
            : 'unknown';
      if (code === this.lastErrorCode) return;
      this.lastErrorCode = code;
      this.logger.warn(`Valkey client for session lists failing (code=${code})`);
    });
    this.redis.on('ready', () => {
      this.lastErrorCode = null;
    });
  }

  async liveSessions(zitadelUserId: string): Promise<IndexedSession[]> {
    const indexKey = sessionIndexKey(zitadelUserId);
    const members = await this.redis.smembers(indexKey);
    const stale: string[] = [];
    const candidates: IndexedSession[] = [];
    for (const member of members) {
      const match = /^(workspace|portal):([0-9a-f]{64})$/.exec(member);
      const app = match?.[1];
      const ref = match?.[2];
      if (app === undefined || ref === undefined) {
        stale.push(member);
        continue;
      }
      candidates.push({ app: app === 'workspace' ? 'workspace' : 'portal', ref, member });
    }

    const checked = await Promise.all(
      candidates.map(async (session) => ({
        session,
        exists: await this.redis.exists(keyOf(session)),
      })),
    );
    const live: IndexedSession[] = [];
    for (const { session, exists } of checked) {
      if (exists === 0) stale.push(session.member);
      else live.push(session);
    }
    if (stale.length > 0) await this.redis.srem(indexKey, ...stale);
    return live;
  }

  async secondsLeft(session: IndexedSession): Promise<number> {
    const ttl = await this.redis.ttl(keyOf(session));
    return ttl > 0 ? ttl : 0;
  }

  async revoke(zitadelUserId: string, session: IndexedSession, seconds: number): Promise<void> {
    await this.redis.set(
      sessionRevokeKey(session.ref),
      new Date().toISOString(),
      'EX',
      Math.max(1, seconds),
    );
    await this.redis.srem(sessionIndexKey(zitadelUserId), session.member);
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
