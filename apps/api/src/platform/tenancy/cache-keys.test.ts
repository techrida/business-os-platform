// The Valkey key inventory: every prefix is tenant-scoped or says why not (K1, K2), and every source file that
// talks to Valkey is mapped to prefixes the inventory lists (K3). K3 reads the files as text; it imports none.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { assertCacheKeyInventory, cacheKeyInventoryProblems } from '../../testing/isolation/checks';
import { CACHE_KEY_INVENTORY } from './cache-keys';

const ROOT = resolve(fileURLToPath(new URL('../../../../../', import.meta.url)));

/** Every file that talks to Valkey, from the repository root, and the key prefixes it writes or reads. */
const KEY_FILES: Record<string, readonly string[]> = {
  'apps/api/src/platform/notify/postal-replay.guard.ts': ['postal-hook:'],
  'apps/api/src/platform/alerts/alerts.store.ts': [
    't:<tenantId>:alert:',
    't:<tenantId>:ops:size:',
    'bos:ops:alert-since:',
    'bos:ops:backup-last-success:',
    'bos:ops:size:database',
    'bos:ops:restore-drill:last',
  ],
  'apps/api/src/platform/api-clients/request-limiter.ts': [
    't:<tenantId>:api-rl:',
    't:<tenantId>:upload-mb:',
  ],
  'apps/api/src/platform/documents/valkey-link-store.ts': ['dl:'],
  'apps/api/src/platform/health/health.service.ts': ['bos:valkey-instance', 'bull:'],
  'apps/api/src/platform/users/sign-out-marks.ts': ['bos:sign-out:'],
  'apps/portal/src/lib/oidc.ts': ['pt:oidc:', 'pt:oidc:redeem:'],
  'apps/portal/src/lib/rate-limit.ts': ['pt:rl:login:'],
  'apps/portal/src/lib/session.ts': ['pt:sess:', 'bos:sign-out:'],
  'apps/portal/src/lib/valkey-health.ts': [],
  'apps/portal/src/lib/valkey-instance.server.ts': ['bos:valkey-instance'],
  'apps/workspace/src/lib/memo-working-draft.ts': ['ws:memo-draft:', 'ws:memo-draft-index:'],
  'apps/workspace/src/lib/oidc.ts': ['ws:oidc:', 'ws:oidc:redeem:'],
  'apps/workspace/src/lib/rate-limit.ts': ['ws:rl:login:'],
  'apps/workspace/src/lib/session.ts': ['ws:sess:', 'bos:sign-out:'],
  'apps/workspace/src/lib/valkey-health.ts': [],
  'apps/workspace/src/lib/valkey-instance.server.ts': ['bos:valkey-instance'],
};

const TALKS_TO_VALKEY = /from 'ioredis'|\bgetRedis\(\)|\bgetOidcRedis\(\)|\.connection\.client\b/;
/** A key prefix written as a literal (`'ws:sess:'`, `` `bos:ops:alert-since:${rule}` ``); templated parts end it. */
const PREFIX_LITERAL = /['"`]((?:ws|pt|bos|dl|bull):[a-z0-9-][a-z0-9:-]*)/g;

/** The `src` folders of every app and package, from the repository root. */
function sourceRoots(): string[] {
  const roots: string[] = [];
  for (const group of ['apps', 'packages']) {
    for (const entry of readdirSync(join(ROOT, group), { withFileTypes: true })) {
      if (entry.isDirectory()) roots.push(`${group}/${entry.name}/src`);
    }
  }
  return roots;
}

/** Non-test source files whose text talks to Valkey, from the repository root, sorted. */
function keyFiles(): string[] {
  const found: string[] = [];
  for (const root of sourceRoots()) {
    let names: string[];
    try {
      names = readdirSync(join(ROOT, root), { recursive: true, encoding: 'utf8' });
    } catch {
      continue; // an app or package without a src folder
    }
    for (const name of names) {
      const path = `${root}/${name.split('\\').join('/')}`;
      if (!/\.tsx?$/.test(path)) continue;
      if (path.includes('.test.') || path.includes('/test/') || path.includes('node_modules')) {
        continue;
      }
      if (TALKS_TO_VALKEY.test(readFileSync(join(ROOT, path), 'utf8'))) found.push(path);
    }
  }
  return found.sort();
}

describe('cache key inventory', () => {
  it('the inventory has no problem', () => {
    expect(() => assertCacheKeyInventory()).not.toThrow();
    expect(cacheKeyInventoryProblems(CACHE_KEY_INVENTORY)).toEqual([]);
  });

  const valid = { prefix: 'ok:', tenantScoped: false, why: 'a long enough reason here' };
  it.each([
    [
      'a tenant-scoped prefix outside t:<tenantId>:',
      [{ prefix: 'x:', tenantScoped: true, why: 'a long enough reason here' }],
      'must start with t:<tenantId>:',
    ],
    [
      'a t: prefix marked not tenant-scoped',
      [{ prefix: 't:<tenantId>:y:', tenantScoped: false, why: 'a long enough reason here' }],
      'marked not tenant-scoped',
    ],
    [
      'a short reason',
      [{ prefix: 'z:', tenantScoped: false, why: 'short' }],
      'at least 20 characters',
    ],
    ['a prefix listed twice', [valid, valid], 'listed twice'],
  ])('the inventory check names %s', (_name, rows, problem) => {
    const problems = cacheKeyInventoryProblems(rows);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(problem);
  });

  it('every file that talks to Valkey is mapped and its prefixes are listed', () => {
    const found = keyFiles();
    const mapped = Object.keys(KEY_FILES).sort();
    expect(
      found.filter((f) => !mapped.includes(f)),
      'files that talk to Valkey but are not in KEY_FILES',
    ).toEqual([]);
    expect(
      mapped.filter((f) => !found.includes(f)),
      'KEY_FILES entries that no longer talk to Valkey',
    ).toEqual([]);
    const listed = new Set(CACHE_KEY_INVENTORY.map((row) => row.prefix));
    const unlisted = Object.entries(KEY_FILES).flatMap(([file, prefixes]) =>
      prefixes.filter((p) => !listed.has(p)).map((p) => `${file}: ${p}`),
    );
    expect(unlisted, 'prefixes missing from CACHE_KEY_INVENTORY').toEqual([]);
  });

  it('every key prefix literal in a file that talks to Valkey is listed', () => {
    const listed = new Set(CACHE_KEY_INVENTORY.map((row) => row.prefix));
    const unlisted = Object.keys(KEY_FILES).flatMap((file) =>
      [...readFileSync(join(ROOT, file), 'utf8').matchAll(PREFIX_LITERAL)]
        .map((m) => m[1]!)
        .filter((prefix) => !listed.has(prefix))
        .map((prefix) => `${file}: ${prefix}`),
    );
    expect(unlisted, 'prefix literals missing from CACHE_KEY_INVENTORY').toEqual([]);
  });
});
