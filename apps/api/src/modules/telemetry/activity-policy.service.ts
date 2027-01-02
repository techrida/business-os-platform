import {
  ACTIVITY_HARD_END_UTC,
  ACTIVITY_LEASE_MAX_SECONDS,
  ACTIVITY_MAX_ACTIVATION_LEASE_DAYS,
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

const MAX_ACTIVATION_LEASE_MS = ACTIVITY_MAX_ACTIVATION_LEASE_DAYS * 86_400_000;

export function parseStoredPolicy(raw: string | null): StoredActivityPolicy | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredActivityPolicy>;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (
      typeof parsed.mode !== 'string' ||
      !(ACTIVITY_MODES as readonly string[]).includes(parsed.mode) ||
      typeof parsed.policy !== 'number' ||
      !Number.isSafeInteger(parsed.policy) ||
      parsed.policy < 1 ||
      typeof parsed.expiresAtMs !== 'number' ||
      !Number.isSafeInteger(parsed.expiresAtMs) ||
      parsed.expiresAtMs < 0 ||
      (parsed.disabled !== true && parsed.expiresAtMs <= 0) ||
      (parsed.disabled !== undefined && typeof parsed.disabled !== 'boolean')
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
  invalid: boolean;
}

interface RawPolicyState {
  killSwitch: boolean;
  stored: StoredActivityPolicy | null;
  invalid: boolean;
}

@Injectable()
export class ActivityPolicyService implements OnModuleDestroy {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly operatorAllowlist: ReadonlySet<string>;
  private readonly immutableEnvironment: string;
  private readonly immutableEnvMode: ActivityMode;
  private readonly immutableHardEndUtc: string;
  private readonly immutableBuildId: string;
  private redis: Redis | undefined;

  constructor(private readonly config: AppConfig) {
    const raw = this.config.DIAG_OPERATOR_SUBS ?? '';
    this.operatorAllowlist = new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    );
    const env = (this.config.DIAG_ENV ?? this.config.NODE_ENV ?? 'production').trim();
    this.immutableEnvironment = env.length > 0 ? env : 'production';
    const configuredMode = this.config.DIAG_ACTIVITY_MODE ?? 'off';
    // Synthetic capture is never available in a production build, nor without explicit enablement.
    this.immutableEnvMode =
      configuredMode === 'synthetic' &&
      (this.config.NODE_ENV === 'production' ||
        this.config.DIAG_SYNTHETIC_ENABLED !== 'true')
        ? 'off'
        : configuredMode;
    this.immutableHardEndUtc = (() => {
      const fixedCeiling = Date.parse(ACTIVITY_HARD_END_UTC);
      const configured = this.config.DIAG_HARD_END_UTC;
      if (!configured) return ACTIVITY_HARD_END_UTC;
      const parsed = Date.parse(configured);
      if (!Number.isFinite(parsed)) return configured;
      // An environment override may shorten the fixed ceiling, never extend it.
      return new Date(Math.min(parsed, fixedCeiling)).toISOString();
    })();
    this.immutableBuildId = this.config.DIAG_BUILD_ID ?? 'unknown';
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
      this.redis.on('error', () => {
        // Policy reads fail closed on errors; never log connection details.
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

  /** Environment is captured once at construction and cannot be changed by later config mutation. */
  get environment(): string {
    return this.immutableEnvironment;
  }

  get buildId(): string {
    return this.immutableBuildId;
  }

  get envMode(): ActivityMode {
    return this.immutableEnvMode;
  }

  get hardEndUtc(): string {
    return this.immutableHardEndUtc;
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

  private async readState(surface: ActivitySurface): Promise<RawPolicyState> {
    if (this.envMode === 'off') return { killSwitch: false, stored: null, invalid: false };
    const cacheKey = `${this.environment}:${surface}`;
    const now = Date.now();
    const hit = this.cache.get(cacheKey);
    if (hit && now - hit.fetchedAt < ACTIVITY_POLICY_CACHE_MS) {
      return { killSwitch: hit.killSwitch, stored: hit.stored, invalid: hit.invalid };
    }
    const client = this.getRedis();
    if (!client) {
      return { killSwitch: true, stored: null, invalid: false };
    }
    try {
      const [disabledRaw, policyRaw] = await client.mget(
        DIAG_DISABLE_KEY,
        DIAG_POLICY_KEY(this.environment, surface),
      );
      const stored = policyRaw ? parseStoredPolicy(policyRaw) : null;
      const entry: CacheEntry = {
        fetchedAt: now,
        killSwitch: disabledRaw === '1' || disabledRaw === 'true',
        stored,
        invalid: Boolean(policyRaw) && stored === null,
      };
      this.cache.set(cacheKey, entry);
      return { killSwitch: entry.killSwitch, stored: entry.stored, invalid: entry.invalid };
    } catch {
      return { killSwitch: true, stored: null, invalid: false };
    }
  }

  async readRaw(
    surface: ActivitySurface,
  ): Promise<{ killSwitch: boolean; stored: StoredActivityPolicy | null }> {
    const state = await this.readState(surface);
    return { killSwitch: state.killSwitch, stored: state.stored };
  }

  async evaluate(input: {
    surface: ActivitySurface;
    optIn: boolean;
    hasAlias: boolean;
    serviceOnly?: boolean;
    nowMs?: number;
  }): Promise<EffectiveActivityPolicy> {
    const nowMs = input.nowMs ?? Date.now();
    if (this.envMode === 'off') {
      return { mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0, reason: 'env_off' };
    }
    const { killSwitch, stored, invalid } = await this.readState(input.surface);
    if (killSwitch) {
      return { mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0, reason: 'kill_switch' };
    }
    const hardEndMs = Date.parse(this.hardEndUtc);
    if (!Number.isFinite(hardEndMs) || nowMs >= hardEndMs) {
      return { mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0, reason: 'hard_end_passed' };
    }
    if (!stored) {
      return {
        mode: 'off',
        policy: 0,
        leaseUntilMs: 0,
        expiresAtMs: 0,
        reason: invalid ? 'policy_invalid' : 'policy_missing',
      };
    }
    if (stored.disabled) {
      return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'kill_switch' };
    }
    // Fail closed on a policy whose expiry exceeds the approved activation-lease bound.
    if (stored.expiresAtMs > nowMs + MAX_ACTIVATION_LEASE_MS) {
      return { mode: 'off', policy: 0, leaseUntilMs: 0, expiresAtMs: 0, reason: 'policy_invalid' };
    }
    if (stored.expiresAtMs <= nowMs) {
      return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'policy_expired' };
    }
    if (!input.serviceOnly) {
      if (!input.optIn) {
        return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'opt_out' };
      }
      if (!input.hasAlias) {
        return { mode: 'off', policy: stored.policy, leaseUntilMs: 0, expiresAtMs: 0, reason: 'no_alias' };
      }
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

  /** Server-issued facts still honor env, kill switch, hard end and policy expiry, without user opt-in/alias. */
  async evaluateService(surface: ActivitySurface, nowMs?: number): Promise<EffectiveActivityPolicy> {
    return this.evaluate({
      surface,
      optIn: false,
      hasAlias: false,
      serviceOnly: true,
      ...(nowMs !== undefined ? { nowMs } : {}),
    });
  }

  async publishPolicy(
    surface: ActivitySurface,
    policy: StoredActivityPolicy,
    disabled?: boolean,
  ): Promise<void> {
    if (disabled !== undefined && typeof disabled !== 'boolean') {
      throw new Error('Invalid diagnostics kill switch value');
    }
    const isDisable = disabled === true || policy.disabled === true;
    const candidate: StoredActivityPolicy = isDisable
      ? { ...policy, disabled: true }
      : policy;
    const parsed = parseStoredPolicy(JSON.stringify(candidate));
    if (!parsed) {
      throw new Error('Invalid diagnostics policy payload');
    }
    if (!isDisable) {
      const now = Date.now();
      if (parsed.expiresAtMs <= now) {
        throw new Error('Diagnostics policy expiry must be in the future');
      }
      if (parsed.expiresAtMs > now + MAX_ACTIVATION_LEASE_MS) {
        throw new Error('Diagnostics policy expiry exceeds the activation lease bound');
      }
      const hardEndMs = Date.parse(this.hardEndUtc);
      if (!Number.isFinite(hardEndMs) || parsed.expiresAtMs > hardEndMs) {
        throw new Error('Diagnostics policy expiry exceeds the hard end');
      }
    }
    const client = this.getRedis();
    if (!client) throw new Error('Valkey unavailable for diagnostics policy publish');
    const key = DIAG_POLICY_KEY(this.environment, surface);
    const storedPayload: StoredActivityPolicy = {
      mode: parsed.mode,
      policy: parsed.policy,
      expiresAtMs: parsed.expiresAtMs,
      ...(policy.disabled !== undefined
        ? { disabled: policy.disabled }
        : isDisable && parsed.expiresAtMs === 0
          ? { disabled: true }
          : {}),
    };
    const serialized = JSON.stringify(storedPayload);
    if (typeof client.multi === 'function') {
      const tx = client.multi();
      tx.set(key, serialized);
      if (disabled !== undefined) {
        if (disabled) tx.set(DIAG_DISABLE_KEY, '1');
        else tx.del(DIAG_DISABLE_KEY);
      }
      const results = await tx.exec();
      if (!results || results.some(([err]) => err)) {
        throw new Error('Failed to publish diagnostics policy atomically');
      }
    } else {
      await client.set(key, serialized);
      if (disabled !== undefined) {
        if (disabled) await client.set(DIAG_DISABLE_KEY, '1');
        else await client.del(DIAG_DISABLE_KEY);
      }
    }
    this.invalidateCache(surface);
  }
}
