// Alert state in Valkey (no table, design-platform "No table for ... alerts"): the "already sent" claim of each
// occurrence, the "over the limit since" mark of a queue, the backup heartbeat another process writes, and one size
// sample a day per series. Valkey runs with appendonly in the stack, so the state survives a restart.
import type { AlertRule } from '@bos/contracts';
import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';
import { z } from 'zod';

import { CoreConfig } from '../config/config';
import { redisOptionsFromUrl } from '../queue/redis-options';
import {
  ALERT_DEDUPE_KEY_MAX,
  ALERT_DEDUPE_TTL_SECONDS,
  type BackupKind,
  SIZE_SAMPLE_KEEP_DAYS,
} from './alerts.constants';

/** How long an alert store command waits to connect, and for its answer. */
export const ALERTS_STORE_TIMEOUT_MS = 1_500;

// Valkey key builders. The only place these key texts are written.
export function alertDedupeKey(tenantId: string, dedupeKey: string): string {
  return `t:${tenantId}:alert:${dedupeKey}`;
}
export function alertSinceKey(rule: AlertRule, subject: string): string {
  return `bos:ops:alert-since:${rule}:${subject}`;
}
export function backupLastSuccessKey(kind: BackupKind): string {
  return `bos:ops:backup-last-success:${kind}`;
}
export const DATABASE_SIZE_SERIES = 'bos:ops:size:database';
/** The last result infra/backup/restore-drill.sh published (one JSON line); written by the host, never by the apps. */
export const RESTORE_DRILL_LAST_KEY = 'bos:ops:restore-drill:last';
export function fileStoreSizeSeries(tenantId: string): string {
  return `t:${tenantId}:ops:size:files`;
}

export interface RestoreDrillLast {
  result: 'pass' | 'fail';
  /** Unix seconds when the drill finished. */
  at: number;
  /** The step that failed, or null on a pass. */
  step: string | null;
}

// Only these members are read; the drill also writes rto_seconds, pitr, twoTenant and others, which z.object strips.
const RestoreDrillLastSchema = z.object({
  result: z.enum(['pass', 'fail']),
  at: z.number().int().positive(),
  step: z.string().max(80).optional(),
});

@Injectable()
export class AlertsStore implements OnApplicationShutdown {
  private readonly redis: Redis;
  private readonly logger = new Logger('AlertsStore');
  /** The last error code logged, so a Valkey that stays down logs once per kind of failure, not on every retry. */
  private lastErrorCode: string | null = null;

  constructor(config: CoreConfig) {
    // lazyConnect: building the module must not need Valkey.
    // replyMapping 'legacy' keeps the v5 reply shapes on the RESP3 wire (see ValkeyLinkStore).
    this.redis = new Redis({
      ...(redisOptionsFromUrl(config.VALKEY_URL) as RedisOptions),
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: ALERTS_STORE_TIMEOUT_MS,
      commandTimeout: ALERTS_STORE_TIMEOUT_MS,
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
      this.logger.warn(`Valkey client for alerts failing (code=${code})`);
    });
    this.redis.on('ready', () => {
      this.lastErrorCode = null;
    });
  }

  private dedupeKey(tenantId: string, dedupeKey: string): string {
    return alertDedupeKey(tenantId, dedupeKey.slice(0, ALERT_DEDUPE_KEY_MAX));
  }

  /** True when this call claimed the occurrence: it was not claimed in the last ALERT_DEDUPE_TTL_SECONDS. */
  async claimOccurrence(tenantId: string, dedupeKey: string): Promise<boolean> {
    // SET key value EX ttl NX answers "OK" only when the key did not exist.
    const answer = await this.redis.set(
      this.dedupeKey(tenantId, dedupeKey),
      '1',
      'EX',
      ALERT_DEDUPE_TTL_SECONDS,
      'NX',
    );
    return answer === 'OK';
  }

  async releaseOccurrence(tenantId: string, dedupeKey: string): Promise<void> {
    await this.redis.del(this.dedupeKey(tenantId, dedupeKey));
  }

  /** Unix seconds since when `subject` has been over its limit: the stored value, or `nowSeconds`, stored now. */
  async markSince(rule: AlertRule, subject: string, nowSeconds: number): Promise<number> {
    const key = alertSinceKey(rule, subject);
    await this.redis.set(key, String(nowSeconds), 'NX');
    const stored = await this.redis.get(key);
    const since = stored === null ? Number.NaN : Number(stored);
    return Number.isFinite(since) ? since : nowSeconds;
  }

  async clearSince(rule: AlertRule, subject: string): Promise<void> {
    await this.redis.del(alertSinceKey(rule, subject));
  }

  /** Unix seconds of the last successful backup of `kind`, or null when nothing recorded it. */
  async backupLastSuccess(kind: BackupKind): Promise<number | null> {
    const raw = await this.redis.get(backupLastSuccessKey(kind));
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  }

  /** The last result restore-drill.sh published, or null when there is none or it cannot be read. */
  async restoreDrillLast(): Promise<RestoreDrillLast | null> {
    const raw = await this.redis.get(RESTORE_DRILL_LAST_KEY);
    if (raw === null) return null;
    try {
      const parsed = RestoreDrillLastSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return null;
      const { result, at, step } = parsed.data;
      return { result, at, step: step ?? null };
    } catch {
      return null;
    }
  }

  /** Stores `bytes` as the sample of `day` (days since 1970-01-01 UTC) unless that day already has one. */
  async recordSizeSample(series: string, day: number, bytes: number): Promise<void> {
    await this.redis.hsetnx(series, String(day), String(bytes));
    await this.redis.hdel(series, String(day - SIZE_SAMPLE_KEEP_DAYS));
  }

  /**
   * The sample of the newest day in `day .. day + 6` that has one, or null. The tick passes `today - 13`, so it reads
   * the newest sample from 7 to 13 days ago.
   */
  async sizeSampleOnOrAfter(series: string, day: number): Promise<number | null> {
    const fields = Array.from({ length: 7 }, (_, i) => String(day + i));
    const values = await this.redis.hmget(series, ...fields);
    for (let i = values.length - 1; i >= 0; i -= 1) {
      const value = values[i];
      if (value === null || value === undefined) continue;
      const bytes = Number(value);
      if (Number.isFinite(bytes)) return bytes;
    }
    return null;
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
