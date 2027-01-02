import { sessionIndexKey, sessionRevokeKey, type SignInApp } from '@bos/contracts';
import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

import { CoreConfig } from '../../platform/config/config';
import { redisOptionsFromUrl } from '../../platform/queue/redis-options';

/** How long a session-directory command may wait to connect, and for its answer. */
export const SESSION_DIRECTORY_TIMEOUT_MS = 2_000;

/** API-only per-user telemetry consent key read by scoped service-fact ingest (fail closed when absent). */
export const DIAG_CONSENT_KEY = (tenantId: string, userId: string): string =>
  `t:${tenantId}:diag:consent:${userId}`;
/** Per-user opt-in override read by the web apps' diagnostics session projection (tenant + internal user id). */
export const DIAG_OPTIN_OVERRIDE_KEY = (tenantId: string, userId: string): string =>
  `bos:diag:policy:optin:${tenantId}:${userId}`;
export const DIAG_CONSENT_TTL_SECONDS = 60;
export const DIAG_OPTIN_OVERRIDE_TTL_SECONDS = 86_400;

export interface DiagnosticPreferenceInput {
  tenantId: string;
  userId: string;
  optIn: boolean;
  /** Monotonic revision from the committed preference update; stale writes are ignored. */
  revision: string;
}

export interface DiagnosticConsentInput {
  tenantId: string;
  userId: string;
  optIn: boolean;
}

/** GET-side consent refresh: never writes the override, and refuses when a newer PATCH said otherwise. */
export const REFRESH_CONSENT_LUA = `
local override = redis.call('GET', KEYS[1])
local desired = ARGV[1]
local consentKey = KEYS[2]
if desired == '1' then
  if override == '0' then return 0 end
  redis.call('SET', consentKey, '1', 'EX', tonumber(ARGV[2]))
  return 1
end
if override == '1' then return 0 end
redis.call('DEL', consentKey)
return 1
`;

/** PATCH-side propagation: only the newest committed revision writes override, consent and revision. */
export const SET_PREFERENCE_LUA = `
local incoming = tonumber(ARGV[2])
local current = tonumber(redis.call('GET', KEYS[3]) or '0')
if incoming <= current then return 0 end
redis.call('SET', KEYS[3], ARGV[2], 'EX', tonumber(ARGV[3]))
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[4]))
if ARGV[1] == '1' then
  redis.call('SET', KEYS[2], '1', 'EX', tonumber(ARGV[5]))
else
  redis.call('DEL', KEYS[2])
end
return 1
`;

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
  /**
   * Post-commit preference invalidation across all active sessions: sets the per-user opt-in override
   * (read by both web apps) and refreshes or clears the short-lived service-fact consent key, guarded by
   * the committed revision so an older concurrent PATCH never overwrites a newer one.
   */
  abstract setDiagnosticPreference(input: DiagnosticPreferenceInput): Promise<boolean>;
  /**
   * Read-side refresh of the short-lived consent key and override check, never writing the override.
   * Returns false when the override already reflects a newer preference than the value read.
   */
  abstract refreshDiagnosticConsent(input: DiagnosticConsentInput): Promise<boolean>;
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

  async setDiagnosticPreference(input: DiagnosticPreferenceInput): Promise<boolean> {
    const overrideKey = DIAG_OPTIN_OVERRIDE_KEY(input.tenantId, input.userId);
    const result = await this.redis.eval(
      SET_PREFERENCE_LUA,
      3,
      overrideKey,
      DIAG_CONSENT_KEY(input.tenantId, input.userId),
      `${overrideKey}:revision`,
      input.optIn ? '1' : '0',
      input.revision,
      String(DIAG_OPTIN_OVERRIDE_TTL_SECONDS),
      String(DIAG_OPTIN_OVERRIDE_TTL_SECONDS),
      String(DIAG_CONSENT_TTL_SECONDS),
    );
    if (result !== 1 && result !== 0) throw new Error('Valkey diagnostic preference update failed');
    return result === 1;
  }

  async refreshDiagnosticConsent(input: DiagnosticConsentInput): Promise<boolean> {
    const result = await this.redis.eval(
      REFRESH_CONSENT_LUA,
      2,
      DIAG_OPTIN_OVERRIDE_KEY(input.tenantId, input.userId),
      DIAG_CONSENT_KEY(input.tenantId, input.userId),
      input.optIn ? '1' : '0',
      String(DIAG_CONSENT_TTL_SECONDS),
    );
    if (result !== 1 && result !== 0) throw new Error('Valkey diagnostic consent refresh failed');
    return result === 1;
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
