import { afterEach, describe, expect, it } from 'vitest';

import { sessionIndexKey, sessionRevokeKey } from '@bos/contracts';

import type { CoreConfig } from '../../platform/config/config';
import { ValkeySessionDirectory } from './session-directory.js';

describe('ValkeySessionDirectory', () => {
  let directory: ValkeySessionDirectory | undefined;

  afterEach(() => {
    directory?.onApplicationShutdown();
    directory = undefined;
  });

  it("reads live entries, drops stale ones, and writes the revoke key with the session's remaining life", async () => {
    const refA = 'a'.repeat(64);
    const refB = 'b'.repeat(64);
    const indexKey = sessionIndexKey('u1');
    const members = new Map([[indexKey, [`workspace:${refA}`, `portal:${refB}`, 'junk']]]);
    const sessionKeys = new Map([[`ws:sess:${refA}`, 900]]);
    const revoked = new Map<string, { value: string; seconds: number }>();
    const removals: Array<{ key: string; members: string[] }> = [];
    const redis = {
      smembers(key: string): Promise<string[]> {
        return Promise.resolve([...(members.get(key) ?? [])]);
      },
      exists(key: string): Promise<number> {
        return Promise.resolve(sessionKeys.has(key) ? 1 : 0);
      },
      ttl(key: string): Promise<number> {
        return Promise.resolve(sessionKeys.get(key) ?? revoked.get(key)?.seconds ?? -2);
      },
      set(key: string, value: string, mode: string, seconds: number): Promise<'OK'> {
        if (mode !== 'EX') throw new Error('unexpected expiry mode');
        revoked.set(key, { value, seconds });
        return Promise.resolve('OK');
      },
      srem(key: string, ...removed: string[]): Promise<number> {
        removals.push({ key, members: removed });
        const current = members.get(key) ?? [];
        const next = current.filter((member) => !removed.includes(member));
        members.set(key, next);
        return Promise.resolve(current.length - next.length);
      },
      disconnect(): void {},
    };

    directory = new ValkeySessionDirectory({ VALKEY_URL: 'redis://127.0.0.1:1' } as CoreConfig);
    directory.onApplicationShutdown();
    Object.defineProperty(directory, 'redis', { configurable: true, value: redis });

    const live = await directory.liveSessions('u1');
    expect(live).toEqual([{ app: 'workspace', ref: refA, member: `workspace:${refA}` }]);
    expect(removals).toHaveLength(1);
    expect(removals[0]?.key).toBe(indexKey);
    expect(new Set(removals[0]?.members)).toEqual(new Set([`portal:${refB}`, 'junk']));

    const [session] = live;
    if (session === undefined) throw new Error('session was not returned');
    expect(await directory.secondsLeft(session)).toBe(900);
    expect(
      await directory.secondsLeft({ app: 'portal', ref: refB, member: `portal:${refB}` }),
    ).toBe(0);
    await directory.revoke('u1', session, 900);

    expect(removals).toHaveLength(2);
    expect(removals[1]?.key).toBe(indexKey);
    expect(new Set(removals[1]?.members)).toEqual(new Set([`workspace:${refA}`]));
    const revoke = revoked.get(sessionRevokeKey(refA));
    expect(revoke).toMatchObject({ seconds: 900 });
    if (revoke === undefined) throw new Error('revoke key was not written');
    expect(new Date(revoke.value).toISOString()).toBe(revoke.value);
    const revokeTtl = await redis.ttl(sessionRevokeKey(refA));
    expect(revokeTtl).toBeGreaterThanOrEqual(1);
    expect(revokeTtl).toBeLessThanOrEqual(900);
  });

  it('writes the API-only consent key and the tenant-scoped override with atomic revision/compare scripts', async () => {
    const calls: Array<{ script: string; keys: string[]; args: string[] }> = [];
    let evalResult: number = 1;
    const evalMock = async (script: string, numKeys: number, ...rest: string[]) => {
      calls.push({ script, keys: rest.slice(0, numKeys), args: rest.slice(numKeys) });
      return evalResult;
    };
    const redis = {
      eval: evalMock,
      disconnect(): void {},
    };
    directory = new ValkeySessionDirectory({ VALKEY_URL: 'redis://127.0.0.1:1' } as CoreConfig);
    directory.onApplicationShutdown();
    Object.defineProperty(directory, 'redis', { configurable: true, value: redis });

    const tenant = '11111111-1111-4111-8111-111111111111';
    const user = '33333333-3333-4333-8333-333333333333';
    expect(
      await directory.setDiagnosticPreference({
        tenantId: tenant,
        userId: user,
        optIn: false,
        revision: '1767350000000000',
      }),
    ).toBe(true);
    expect(calls[0]?.keys).toEqual([
      `bos:diag:policy:optin:${tenant}:${user}`,
      `t:${tenant}:diag:consent:${user}`,
      `bos:diag:policy:optin:${tenant}:${user}:revision`,
    ]);
    expect(calls[0]?.args.slice(0, 2)).toEqual(['0', '1767350000000000']);
    expect(calls[0]?.script).toContain('incoming <= current');
    expect(calls[0]?.script).toContain("redis.call('DEL', KEYS[2])");

    calls.length = 0;
    evalResult = 0;
    expect(
      await directory.refreshDiagnosticConsent({ tenantId: tenant, userId: user, optIn: true }),
    ).toBe(false);
    expect(calls[0]?.keys).toEqual([
      `bos:diag:policy:optin:${tenant}:${user}`,
      `t:${tenant}:diag:consent:${user}`,
    ]);
    expect(calls[0]?.script).not.toContain("redis.call('SET', KEYS[1]");
    expect(calls[0]?.script).not.toContain('revision');
  });
});
