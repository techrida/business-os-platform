import {
  ACTIVITY_HARD_END_UTC,
  ACTIVITY_LEASE_MAX_SECONDS,
  ACTIVITY_MAX_ACTIVATION_LEASE_DAYS,
  ACTIVITY_MODES,
  DIAG_DISABLE_KEY,
  DIAG_POLICY_KEY,
  type ActivityMode,
  type ActivitySurface,
} from '@bos/contracts/constants';
import type { Redis } from 'ioredis';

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

/**
 * Per-user telemetry opt-in override written by the API after a committed preference change.
 * Scoped by tenant and internal user id (never shared across tenants for the same IdP subject)
 * and kept under `bos:diag:policy:*` so the web apps' read-only ACL grant covers it.
 * Value `'0'` forces opt-out and `'1'` forces opt-in across all active sessions. Keep the key
 * format in sync with apps/api/src/modules/me/session-directory.ts.
 */
export const diagOptInOverrideKey = (tenantId: string, userId: string): string =>
  `bos:diag:policy:optin:${tenantId}:${userId}`;

/** Lifetime of the opt-in override; outlives any session that predates the preference change. */
export const DIAG_OPT_OVERRIDE_TTL_SECONDS = 86_400;

const MODE_RANK: Readonly<Record<ActivityMode, number>> = {
  off: 0,
  structured: 1,
  synthetic: 2,
};

const MAX_ACTIVATION_LEASE_MS = ACTIVITY_MAX_ACTIVATION_LEASE_DAYS * 86_400_000;

/** Intersects two modes (most restrictive wins). */
export function intersectActivityModes(a: ActivityMode, b: ActivityMode): ActivityMode {
  return MODE_RANK[a] <= MODE_RANK[b] ? a : b;
}

export function offPolicy(reason: EffectiveActivityPolicy['reason'], policy = 0): EffectiveActivityPolicy {
  return { mode: 'off', policy, leaseUntilMs: 0, expiresAtMs: 0, reason };
}

export function parseStoredPolicy(raw: string | null): StoredActivityPolicy | null {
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

/**
 * Pure fail-closed policy evaluation shared by API, Workspace BFF and Portal BFF.
 * Always checks env hard-off, kill switch, hard UTC end date, stored policy expiry,
 * user telemetry opt-in, and presence of a session-bound diagnostic alias.
 */
export function evaluateActivityPolicy(input: {
  nowMs?: number;
  envMode?: ActivityMode;
  hardEndUtc?: string;
  killSwitch: boolean;
  stored: StoredActivityPolicy | null;
  optIn: boolean;
  hasAlias: boolean;
  leaseSeconds?: number;
}): EffectiveActivityPolicy {
  const nowMs = input.nowMs ?? Date.now();
  const envMode = input.envMode ?? 'off';
  if (envMode === 'off') return offPolicy('env_off');
  if (input.killSwitch) return offPolicy('kill_switch');
  const absoluteHardEndMs = Date.parse(ACTIVITY_HARD_END_UTC);
  const requestedHardEndMs = Date.parse(input.hardEndUtc ?? ACTIVITY_HARD_END_UTC);
  const hardEndMs = Number.isFinite(requestedHardEndMs)
    ? Math.min(requestedHardEndMs, absoluteHardEndMs)
    : absoluteHardEndMs;
  if (!Number.isFinite(hardEndMs) || nowMs >= hardEndMs) return offPolicy('hard_end_passed');
  if (!input.stored) return offPolicy('policy_missing');
  if (input.stored.disabled) return offPolicy('kill_switch', input.stored.policy);
  if (input.stored.expiresAtMs > nowMs + MAX_ACTIVATION_LEASE_MS) {
    return offPolicy('policy_invalid', input.stored.policy);
  }
  if (input.stored.expiresAtMs <= nowMs) return offPolicy('policy_expired', input.stored.policy);
  if (!input.optIn) return offPolicy('opt_out', input.stored.policy);
  if (!input.hasAlias) return offPolicy('no_alias', input.stored.policy);

  const mode = intersectActivityModes(envMode, input.stored.mode);
  if (mode === 'off') return offPolicy('env_off', input.stored.policy);

  const expiresAtMs = Math.min(input.stored.expiresAtMs, hardEndMs);
  const leaseMs = Math.min(input.leaseSeconds ?? ACTIVITY_LEASE_MAX_SECONDS, ACTIVITY_LEASE_MAX_SECONDS) * 1000;
  return {
    mode,
    policy: input.stored.policy,
    leaseUntilMs: Math.min(nowMs + leaseMs, expiresAtMs),
    expiresAtMs,
    reason: 'ok',
  };
}

/** Read current policy + kill switch from Valkey. Any error fails closed (returns null/disabled). */
export async function readValkeyActivityPolicy(
  redis: Pick<Redis, 'mget'>,
  env: string,
  surface: ActivitySurface,
): Promise<{ stored: StoredActivityPolicy | null; killSwitch: boolean }> {
  try {
    const [disabledRaw, policyRaw] = await redis.mget(
      DIAG_DISABLE_KEY,
      DIAG_POLICY_KEY(env, surface),
    );
    return {
      killSwitch: disabledRaw === '1' || disabledRaw === 'true',
      stored: parseStoredPolicy(policyRaw ?? null),
    };
  } catch {
    return { killSwitch: true, stored: null };
  }
}
