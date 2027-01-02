import {
  ACTIVITY_HARD_END_UTC,
  ACTIVITY_LEASE_MAX_SECONDS,
  ACTIVITY_MODES,
  ACTIVITY_POLICY_CACHE_MS,
  DIAG_DISABLE_KEY,
  DIAG_POLICY_KEY,
  type ActivityMode,
  type ActivitySurface,
} from '@bos/contracts/constants';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';

import { AppConfig } from '../../platform/config/config';

export interface StoredActivityPolicy {
  mode: ActivityMode;
  policy: number;
  expiresAtMs: number;
  disabled?: boolean;
}

export interface EffectiveActivityPolicy {
  mode: ActivityMode;
  policy: number;
  leaseUntilMs: number;
  expiresAtMs: number;
  reason:
    | 'ok'
    | 'env_off'
    | 'kill_switch'
    | 'hard_end_passed'
    | 'policy_missing'
    | 'policy_invalid'
    | 'policy_expired'
    | 'opt_out'
    | 'no_alias';
}

const MODE_RANK: Readonly<Record<ActivityMode, number>> = {
  off: 0,
  structured: 1,
  synthetic: 2,
};

function parseStoredPolicy(raw: string | null): StoredActivityPolicy | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredActivityPolicy>;
    if (
      typeof parsed.mode !== 'string' ||
      !(ACTIVITY_MODES as readonly string[]).includes(parsed.mode) ||
      typeof parsed.policy !== 'number' ||
      !Number.isInteger(parsed.policy) ||
      parsed.policy < 1 ||
      typeof parsed.expiresAtMs !== 'number' ||
      !Number.isFinite(parsed.expiresAtMs)
    ) {
      return null;
    }
    return {
      mode: parsed.mode as ActivityMode,
      policy: parsed.policy,
      expiresAtMs: parsed.expiresAtMs,
      disabled: parsed.disabled === true,
    };
  } catch {
    return null;
  }
}

interface CacheEntry {
  fetchedAt: number;
  killSwitch: boolean;
  stored: StoredActivityPolicy | null;
}

@Injectable()
export class ActivityPolicyService implements OnModuleDestroy {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly operatorAllowlist: ReadonlySet<string>;
  private redis: Redis | undefined;

  constructor(private readonly config: AppConfig) {
    const raw = this.config.DIAG_OPERATOR_SUBS ?? '';
    this.operatorAllowlist = new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    );
  }

  /** Lazily opens a Valkey connection only when diagnostics is enabled. */
  getRedis(): Redis | undefined {
    if (this.envMode === 'off') return undefined;
    if (!this.redis) {
      this.redis = new Redis(this.config.VALKEY_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 1_500,
      });
    }
    return this.redis;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => undefined);
      this.redis = undefined;
    }
  }

  get environment(): string {
    return this.config.DIAG_ENV ?? this.config.NODE_ENV;
  }

  get buildId(): string {
    return this.config.DIAG_BUILD_ID ?? 'unknown';
  }

  get envMode(): ActivityMode {
    return this.config.DIAG_ACTIVITY_MODE ?? 'off';
  }

  get hardEndUtc(): string {
    return this.config.DIAG_HARD_END_UTC ?? ACTIVITY_HARD_END_UTC;
  }

  /** Named deployment operator allowlist check (required in addition to live RBAC Founder grant). */
  isAuthorizedOperator(sub: string): boolean {
    return this.operatorAllowlist.size > 0 && this.operatorAllowlist.has(sub);
  }

  /** Clear local cache immediately after a policy write or kill switch flip. */
  invalidateCache(surface?: ActivitySurface): void {
    if (!surface) {
      this.cache.clear();
      return;
    }
    this.cache.delete(`${this.environment}:${surface}`);
  }

  async readRaw(
    surface: ActivitySurface,
  ): Promise<{ killSwitch: boolean; stored: StoredActivityPolicy | null }> {
    if (this.envMode === 'off') return { killSwitch: false, stored: null };
    const cacheKey = `${this.environment}:${surface}`;
    const now = Date.now();
    const hit = this.cache.get(cacheKey);
    if (hit && now - hit.fetchedAt < ACTIVITY_POLICY_CACHE_MS) {
      return { killSwitch: hit.killSwitch, stored: hit.stored };
    }
    const client = this.getRedis();
    if (!client) {
      return { killSwitch: true, stored: null };
    }
    try {
      const [disabledRaw, policyRaw] = await client.mget(
        DIAG_DISABLE_KEY,
        DIAG_POLICY_KEY(this.environment, surface),
      );
      const entry: CacheEntry = {
        fetchedAt: now,
        killSwitch: disabledRaw === '1' || disabledRaw === 'true',
        stored: parseStoredPolicy(policyRaw ?? null),
      };
      this.cache.set(cacheKey, entry);
      return { killSwitch: entry.killSwitch, stored: entry.stored };
    } catch {
      return { killSwitch: true, stored: null };
    }
  }

  async evaluate(input: {
    surface: ActivitySurface;
    optIn: boolean;
    hasAlias: boolean;
    nowMs?: number;
  }): Promise<EffectiveActivityPolicy> {
    const nowMs = input.nowMs ?? Date.now();
    if (this.envMode === 'off') {
      return { mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0, reason: 'env_off' };
    }
    const { killSwitch, stored } = await this.readRaw(input.surface);
    if (killSwitch) {
      return { mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0, reason: 'kill_switch' };
    }
    const hardEndMs = Date.parse(this.hardEndUtc);
    if (!Number.isFinite(hardEndMs) || nowMs >= hardEndMs) {
      return { mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0, reason: 'hard_end_passed' };
    }
    if (!stored) {
      return { mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0, reason: 'policy_missing' };
    }
    if (stored.disabled) {
      return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'kill_switch' };
    }
    if (stored.expiresAtMs <= nowMs) {
      return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'policy_expired' };
    }
    if (!input.optIn) {
      return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'opt_out' };
    }
    if (!input.hasAlias) {
      return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'no_alias' };
    }
    const mode = MODE_RANK[this.envMode] <= MODE_RANK[stored.mode] ? this.envMode : stored.mode;
    if (mode === 'off') {
      return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'env_off' };
    }
    const expiresAtMs = Math.min(stored.expiresAtMs, hardEndMs);
    return {
      mode,
      policy: stored.policy,
      leaseUntilMs: Math.min(nowMs + ACTIVITY_LEASE_MAX_SECONDS * 1000, expiresAtMs),
      expiresAtMs,
      reason: 'ok',
    };
  }

  async publishPolicy(
    surface: ActivitySurface,
    policy: StoredActivityPolicy,
    disabled?: boolean,
  ): Promise<void> {
    const client = this.getRedis();
    if (!client) throw new Error('Valkey unavailable for diagnostics policy publish');
    await client.set(DIAG_POLICY_KEY(this.environment, surface), JSON.stringify(policy));
    if (disabled !== undefined) {
      if (disabled) await client.set(DIAG_DISABLE_KEY, '1');
      else await client.del(DIAG_DISABLE_KEY);
    }
    this.invalidateCache(surface);
  }
}
