import {
  ACTIVITY_HARD_END_UTC,
  DIAG_DISABLE_KEY,
  DIAG_POLICY_KEY,
} from '@bos/contracts/constants';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../../platform/config/config';
import { ActivityPolicyService, type StoredActivityPolicy } from './activity-policy.service';

const SURFACE = 'workspace' as const;
const ENV = 'test';

function makeConfig(over: Record<string, unknown> = {}): AppConfig {
  return {
    NODE_ENV: 'development',
    DIAG_ACTIVITY_MODE: 'structured',
    DIAG_ENV: ENV,
    DIAG_BUILD_ID: 'build-1',
    DIAG_OPERATOR_SUBS: 'operator-1, operator-2',
    DIAG_SYNTHETIC_ENABLED: 'false',
    VALKEY_URL: 'redis://127.0.0.1:6379',
    ...over,
  } as unknown as AppConfig;
}

function attachRedis(
  service: ActivityPolicyService,
  rows: { kill?: string | null; policy?: string | null } = {},
) {
  const mget = vi.fn(async () => [rows.kill ?? null, rows.policy ?? null]);
  const set = vi.fn(async () => 'OK');
  const del = vi.fn(async () => 1);
  const multi = vi.fn(() => {
    const chain = {
      set: vi.fn(),
      del: vi.fn(),
      exec: vi.fn(async () => [
        [null, 'OK'],
        [null, 'OK'],
      ]),
    };
    chain.set.mockReturnValue(chain);
    chain.del.mockReturnValue(chain);
    return chain;
  });
  const redis = { mget, set, del, multi, quit: vi.fn(async () => 'OK'), on: vi.fn() };
  (service as unknown as { redis: unknown }).redis = redis;
  return { mget, set, del, multi, redis };
}

function policyJson(over: Partial<StoredActivityPolicy> = {}): string {
  return JSON.stringify({
    mode: 'structured',
    policy: 3,
    expiresAtMs: Date.now() + 600_000,
    ...over,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ActivityPolicyService', () => {
  it('defaults off and never opens Valkey when env mode is off', async () => {
    const service = new ActivityPolicyService(makeConfig({ DIAG_ACTIVITY_MODE: 'off' }));
    expect(service.envMode).toBe('off');
    expect(service.getRedis()).toBeUndefined();
    const out = await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: true });
    expect(out).toMatchObject({ mode: 'off', reason: 'env_off' });
  });

  it('captures immutable environment metadata at construction', () => {
    const config = makeConfig({ DIAG_ENV: 'prod' });
    const service = new ActivityPolicyService(config);
    (config as unknown as { DIAG_ENV: string }).DIAG_ENV = 'dev';
    expect(service.environment).toBe('prod');
    expect(service.buildId).toBe('build-1');
  });

  it('never enables synthetic capture in production or without explicit enablement', () => {
    const prod = new ActivityPolicyService(
      makeConfig({
        NODE_ENV: 'production',
        DIAG_ACTIVITY_MODE: 'synthetic',
        DIAG_SYNTHETIC_ENABLED: 'true',
        DIAG_ENV: 'synthetic',
      }),
    );
    expect(prod.envMode).toBe('off');

    const unenabled = new ActivityPolicyService(
      makeConfig({ DIAG_ACTIVITY_MODE: 'synthetic', DIAG_SYNTHETIC_ENABLED: 'false' }),
    );
    expect(unenabled.envMode).toBe('off');

    const enabled = new ActivityPolicyService(
      makeConfig({
        DIAG_ACTIVITY_MODE: 'synthetic',
        DIAG_SYNTHETIC_ENABLED: 'true',
        DIAG_ENV: 'synthetic',
      }),
    );
    expect(enabled.envMode).toBe('synthetic');
  });

  it('clamps hard-end overrides to the fixed ceiling and honors earlier shutdowns', () => {
    const later = new ActivityPolicyService(
      makeConfig({ DIAG_HARD_END_UTC: '2030-01-01T00:00:00.000Z' }),
    );
    expect(Date.parse(later.hardEndUtc)).toBe(Date.parse(ACTIVITY_HARD_END_UTC));

    const earlier = '2027-01-10T00:00:00.000Z';
    const shorter = new ActivityPolicyService(makeConfig({ DIAG_HARD_END_UTC: earlier }));
    expect(shorter.hardEndUtc).toBe(earlier);
  });

  it('fails closed on invalid, absent, expired and over-bound policies', async () => {
    const service = new ActivityPolicyService(makeConfig());
    const redis = attachRedis(service, { policy: '{not-json' });
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: true })).reason,
    ).toBe('policy_invalid');

    redis.mget.mockResolvedValueOnce([null, null]);
    service.invalidateCache();
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: true })).reason,
    ).toBe('policy_missing');

    redis.mget.mockResolvedValueOnce([null, policyJson({ expiresAtMs: Date.now() - 1 })]);
    service.invalidateCache();
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: true })).reason,
    ).toBe('policy_expired');

    redis.mget.mockResolvedValueOnce([null, policyJson({ expiresAtMs: Date.now() + 8 * 86_400_000 })]);
    service.invalidateCache();
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: true })).reason,
    ).toBe('policy_invalid');

    redis.mget.mockResolvedValueOnce([null, policyJson({ disabled: true })]);
    service.invalidateCache();
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: true })).reason,
    ).toBe('kill_switch');

    redis.mget.mockResolvedValueOnce(['1', policyJson()]);
    service.invalidateCache();
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: true })).reason,
    ).toBe('kill_switch');
  });

  it('requires opt-in and alias for browser policy, but not for server-issued service facts', async () => {
    const service = new ActivityPolicyService(makeConfig());
    const redis = attachRedis(service, { policy: policyJson() });
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: false, hasAlias: true })).reason,
    ).toBe('opt_out');
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: false })).reason,
    ).toBe('no_alias');

    const serviceOnly = await service.evaluateService(SURFACE);
    expect(serviceOnly.mode).toBe('structured');
    expect(serviceOnly.reason).toBe('ok');
    expect(serviceOnly.leaseUntilMs).toBeGreaterThan(Date.now());

    redis.mget.mockResolvedValueOnce(['1', policyJson()]);
    service.invalidateCache();
    expect((await service.evaluateService(SURFACE)).reason).toBe('kill_switch');
  });

  it('intersects stored policy with environment mode and caps the lease at 60 seconds', async () => {
    const service = new ActivityPolicyService(makeConfig());
    const now = 1_800_000_000_000;
    const stored: StoredActivityPolicy = {
      mode: 'synthetic',
      policy: 7,
      expiresAtMs: now + 6 * 86_400_000,
    };
    const redis = attachRedis(service, { policy: JSON.stringify(stored) });
    const out = await service.evaluate({
      surface: SURFACE,
      optIn: true,
      hasAlias: true,
      nowMs: now,
    });
    expect(out.mode).toBe('structured');
    expect(out.leaseUntilMs).toBe(now + 60_000);

    const short = { ...stored, expiresAtMs: now + 10_000 };
    redis.mget.mockResolvedValueOnce([null, JSON.stringify(short)]);
    service.invalidateCache();
    const capped = await service.evaluate({
      surface: SURFACE,
      optIn: true,
      hasAlias: true,
      nowMs: now,
    });
    expect(capped.leaseUntilMs).toBe(now + 10_000);
  });

  it('publishes only bounded, future, hard-end-limited policies atomically', async () => {
    const service = new ActivityPolicyService(makeConfig());
    const fake = attachRedis(service);
    const now = Date.parse('2027-01-02T00:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);

    const valid: StoredActivityPolicy = {
      mode: 'structured',
      policy: 4,
      expiresAtMs: now + 86_400_000,
    };
    await service.publishPolicy(SURFACE, valid, true);
    expect(fake.multi).toHaveBeenCalledOnce();
    const chain = fake.multi.mock.results[0]?.value as {
      set: ReturnType<typeof vi.fn>;
      del: ReturnType<typeof vi.fn>;
    };
    expect(chain.set).toHaveBeenCalledWith(
      DIAG_POLICY_KEY(ENV, SURFACE),
      JSON.stringify(valid),
    );
    expect(chain.set).toHaveBeenCalledWith(DIAG_DISABLE_KEY, '1');

    await expect(
      service.publishPolicy(SURFACE, { ...valid, expiresAtMs: now + 8 * 86_400_000 }),
    ).rejects.toThrow(/activation lease bound/);
    await expect(
      service.publishPolicy(SURFACE, { ...valid, expiresAtMs: now - 1 }),
    ).rejects.toThrow(/future/);
    await expect(
      service.publishPolicy(SURFACE, { ...valid, policy: 0 }),
    ).rejects.toThrow(/Invalid diagnostics policy/);

    nowSpy.mockReturnValue(Date.parse('2027-01-31T23:50:00.000Z'));
    await expect(
      service.publishPolicy(SURFACE, {
        ...valid,
        expiresAtMs: Date.parse('2027-01-31T23:55:00.000Z') + 10 * 60_000,
      }),
    ).rejects.toThrow(/hard end/);

    // Emergency disable with expiresAtMs: 0 succeeds even past hard end and parses cleanly on read.
    const disablePayload: StoredActivityPolicy = {
      mode: 'off',
      policy: 5,
      expiresAtMs: 0,
      disabled: true,
    };
    nowSpy.mockReturnValue(Date.parse('2027-02-05T00:00:00.000Z'));
    await service.publishPolicy(SURFACE, disablePayload, true);
    const disableChain = fake.multi.mock.results[1]?.value as {
      set: ReturnType<typeof vi.fn>;
    };
    expect(disableChain.set).toHaveBeenCalledWith(
      DIAG_POLICY_KEY(ENV, SURFACE),
      JSON.stringify(disablePayload),
    );
    expect(disableChain.set).toHaveBeenCalledWith(DIAG_DISABLE_KEY, '1');

    fake.mget.mockResolvedValueOnce([null, JSON.stringify(disablePayload)]);
    service.invalidateCache();
    expect(
      (await service.evaluate({ surface: SURFACE, optIn: true, hasAlias: true, nowMs: now })).reason,
    ).toBe('kill_switch');
  });

  it('checks the explicit operator allowlist', () => {
    const service = new ActivityPolicyService(makeConfig());
    expect(service.isAuthorizedOperator('operator-1')).toBe(true);
    expect(service.isAuthorizedOperator('operator-2')).toBe(true);
    expect(service.isAuthorizedOperator('someone-else')).toBe(false);
    const none = new ActivityPolicyService(makeConfig({ DIAG_OPERATOR_SUBS: '' }));
    expect(none.isAuthorizedOperator('operator-1')).toBe(false);
  });
});
