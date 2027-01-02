import { describe, expect, it } from 'vitest';

import {
  evaluateActivityPolicy,
  intersectActivityModes,
  parseStoredPolicy,
  readValkeyActivityPolicy,
} from './activity-policy';

const NOW = Date.parse('2027-01-05T12:00:00.000Z');
const FUTURE = Date.parse('2027-01-10T12:00:00.000Z');

describe('activity-policy', () => {
  it('intersects modes conservatively', () => {
    expect(intersectActivityModes('synthetic', 'structured')).toBe('structured');
    expect(intersectActivityModes('structured', 'off')).toBe('off');
    expect(intersectActivityModes('synthetic', 'synthetic')).toBe('synthetic');
  });

  it('fails closed on env_off, kill switch, hard end, missing/expired policy, opt-out, and missing alias', () => {
    const validStored = { mode: 'structured' as const, policy: 2, expiresAtMs: FUTURE };
    expect(
      evaluateActivityPolicy({
        nowMs: NOW,
        envMode: 'off',
        killSwitch: false,
        stored: validStored,
        optIn: true,
        hasAlias: true,
      }).reason,
    ).toBe('env_off');

    expect(
      evaluateActivityPolicy({
        nowMs: NOW,
        envMode: 'structured',
        killSwitch: true,
        stored: validStored,
        optIn: true,
        hasAlias: true,
      }).reason,
    ).toBe('kill_switch');

    expect(
      evaluateActivityPolicy({
        nowMs: Date.parse('2027-02-01T00:00:00.000Z'),
        envMode: 'structured',
        killSwitch: false,
        stored: { mode: 'structured', policy: 2, expiresAtMs: Date.parse('2027-03-01T00:00:00Z') },
        optIn: true,
        hasAlias: true,
      }).reason,
    ).toBe('hard_end_passed');

    expect(
      evaluateActivityPolicy({
        nowMs: NOW,
        envMode: 'structured',
        killSwitch: false,
        stored: null,
        optIn: true,
        hasAlias: true,
      }).reason,
    ).toBe('policy_missing');

    expect(
      evaluateActivityPolicy({
        nowMs: NOW,
        envMode: 'structured',
        killSwitch: false,
        stored: { mode: 'structured', policy: 2, expiresAtMs: NOW - 1 },
        optIn: true,
        hasAlias: true,
      }).reason,
    ).toBe('policy_expired');

    expect(
      evaluateActivityPolicy({
        nowMs: NOW,
        envMode: 'structured',
        killSwitch: false,
        stored: validStored,
        optIn: false,
        hasAlias: true,
      }).reason,
    ).toBe('opt_out');

    expect(
      evaluateActivityPolicy({
        nowMs: NOW,
        envMode: 'structured',
        killSwitch: false,
        stored: validStored,
        optIn: true,
        hasAlias: false,
      }).reason,
    ).toBe('no_alias');
  });

  it('caps lease at 60 s and policy expiry', () => {
    const res = evaluateActivityPolicy({
      nowMs: NOW,
      envMode: 'synthetic',
      killSwitch: false,
      stored: { mode: 'structured', policy: 5, expiresAtMs: FUTURE },
      optIn: true,
      hasAlias: true,
      leaseSeconds: 300,
    });
    expect(res.mode).toBe('structured');
    expect(res.policy).toBe(5);
    expect(res.leaseUntilMs).toBe(NOW + 60_000);
    expect(res.reason).toBe('ok');
  });

  it('rejects a stored policy beyond the 7-day activation ceiling and clamps hard-end overrides', () => {
    const overCeiling = evaluateActivityPolicy({
      nowMs: NOW,
      envMode: 'structured',
      killSwitch: false,
      stored: { mode: 'structured', policy: 5, expiresAtMs: NOW + 7 * 86_400_000 + 1 },
      optIn: true,
      hasAlias: true,
    });
    expect(overCeiling.mode).toBe('off');
    expect(overCeiling.reason).toBe('policy_invalid');

    const clampNow = Date.parse('2027-01-25T12:00:00.000Z');
    const clamped = evaluateActivityPolicy({
      nowMs: clampNow,
      envMode: 'structured',
      killSwitch: false,
      stored: { mode: 'structured', policy: 5, expiresAtMs: Date.parse('2027-02-01T00:00:00.000Z') },
      optIn: true,
      hasAlias: true,
      hardEndUtc: '2027-02-02T00:00:00.000Z',
    });
    expect(clamped.mode).toBe('structured');
    expect(clamped.expiresAtMs).toBe(Date.parse('2027-01-31T23:59:00.000Z'));
    expect(clamped.leaseUntilMs).toBeLessThanOrEqual(clamped.expiresAtMs);
  });

  it('parses valid policies and fails closed on Valkey errors', async () => {
    expect(parseStoredPolicy('not-json')).toBeNull();
    expect(parseStoredPolicy(JSON.stringify({ mode: 'bad', policy: 1, expiresAtMs: FUTURE }))).toBeNull();
    expect(
      parseStoredPolicy(JSON.stringify({ mode: 'structured', policy: 1, expiresAtMs: FUTURE })),
    ).toEqual({ mode: 'structured', policy: 1, expiresAtMs: FUTURE, disabled: false });

    const broken = {
      mget: async () => {
        throw new Error('down');
      },
    };
    const out = await readValkeyActivityPolicy(broken, 'prod', 'workspace');
    expect(out.killSwitch).toBe(true);
    expect(out.stored).toBeNull();
  });
});
