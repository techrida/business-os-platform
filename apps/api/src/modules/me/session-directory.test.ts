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
});
