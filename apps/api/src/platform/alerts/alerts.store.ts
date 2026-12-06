// Alert state in Valkey (no table, design-platform "No table for ... alerts"): the "already sent" claim of each
// occurrence, the "over the limit since" mark of a queue, the backup heartbeat another process writes, and one size
// sample a day per series. Valkey runs with appendonly in the stack, so the state survives a restart.
import type { AlertRule } from '@bos/contracts';
import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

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
export function fileStoreSizeSeries(tenantId: string): string {
  return `t:${tenantId}:ops:size:files`;
}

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
  claimOccurrence(_tenantId: string, _dedupeKey: string): Promise<boolean> {
    throw new Error('not implemented');
  }

  releaseOccurrence(_tenantId: string, _dedupeKey: string): Promise<void> {
    throw new Error('not implemented');
  }

  /** Unix seconds since when `subject` has been over its limit: the stored value, or `nowSeconds`, stored now. */
  markSince(_rule: AlertRule, _subject: string, _nowSeconds: number): Promise<number> {
    throw new Error('not implemented');
  }

  clearSince(_rule: AlertRule, _subject: string): Promise<void> {
    throw new Error('not implemented');
  }

  /** Unix seconds of the last successful backup of `kind`, or null when nothing recorded it. */
  backupLastSuccess(_kind: BackupKind): Promise<number | null> {
    throw new Error('not implemented');
  }

  /** Stores `bytes` as the sample of `day` (days since 1970-01-01 UTC) unless that day already has one. */
  recordSizeSample(_series: string, _day: number, _bytes: number): Promise<void> {
    throw new Error('not implemented');
  }

  /**
   * The sample of the newest day in `day .. day + 6` that has one, or null. The tick passes `today - 13`, so it reads
   * the newest sample from 7 to 13 days ago.
   */
  sizeSampleOnOrAfter(_series: string, _day: number): Promise<number | null> {
    throw new Error('not implemented');
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
