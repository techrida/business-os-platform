// The Valkey key inventory: every prefix is tenant-scoped or says why not (K1, K2), and every source file that
// talks to Valkey is mapped to prefixes the inventory lists (K3). K3 reads the files as text; it imports none.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { assertCacheKeyInventory, cacheKeyInventoryProblems } from '../../testing/isolation/checks';
import { CACHE_KEY_INVENTORY } from './cache-keys';

const ROOT = resolve(fileURLToPath(new URL('../../../../../', import.meta.url)));

/** Every file that talks to Valkey, from the repository root, and the key prefixes it writes or reads. */
const KEY_FILES: Record<string, readonly string[]> = {
  'apps/api/src/modules/telemetry/activity-facts.service.ts': ['t:<tenantId>:diag:consent:'],
  'apps/api/src/modules/telemetry/activity.service.ts': [
    't:<tenantId>:diag:consent:',
    'bos:diag:nonce:',
  ],
  'apps/api/src/modules/telemetry/activity-policy.service.ts': [
    'bos:diag:policy:',
    'bos:diag:policy:disabled',
  ],
  'apps/workspace/src/instrumentation.ts': ['bos:diag:policy:', 'bos:diag:policy:disabled'],
  'apps/portal/src/instrumentation.ts': ['bos:diag:policy:', 'bos:diag:policy:disabled'],
  'packages/bff-core/src/activity-policy.ts': [
    'bos:diag:policy:',
    'bos:diag:policy:disabled',
    'bos:diag:policy:optin:',
  ],
  'packages/bff-core/src/activity-lease.ts': ['bos:diag:policy:', 'bos:diag:policy:disabled'],
  'packages/bff-core/src/activity-forward.ts': [
    'bos:diag:policy:',
    'bos:diag:policy:disabled',
    'ws:diag:rl:',
    'pt:diag:rl:',
  ],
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
  'apps/api/src/modules/me/session-directory.ts': [
    't:<tenantId>:diag:consent:',
    'bos:diag:policy:optin:',
    'ws:sess:',
    'pt:sess:',
    'bos:sessions:',
    'bos:sess-revoked:',
  ],
  'apps/api/src/modules/mcp/mcp.state-store.ts': ['bos:mcp:oauth:'],
  // OIDC facades pass the client to the shared implementation; they build no keys themselves.
  'apps/portal/src/lib/oidc.ts': [],
  'apps/portal/src/lib/valkey-instance.server.ts': ['bos:valkey-instance'],
  'apps/workspace/src/lib/memo-working-draft.ts': ['ws:memo-draft:', 'ws:memo-draft-index:'],
  'apps/workspace/src/lib/oidc.ts': [],
  'apps/workspace/src/lib/valkey-instance.server.ts': ['bos:valkey-instance'],
  'packages/bff-core/src/oidc-client.ts': [
    'pt:oidc:redeem:',
    'pt:oidc:used:',
    'ws:oidc:redeem:',
    'ws:oidc:used:',
  ],
  'packages/bff-core/src/session-store.ts': [
    'bos:diag:policy:optin:',
    'pt:sess:',
    'ws:sess:',
    'bos:sign-out:',
    'bos:sessions:',
    'bos:sess-revoked:',
  ],
  'packages/bff-core/src/valkey-client.ts': [],
  'packages/bff-core/src/valkey-health.ts': [],
};

const TALKS_TO_VALKEY = /from 'ioredis'|\bgetRedis\(\)|\bgetOidcRedis\(\)|\.connection\.client\b/;
/** A key prefix written as a literal (`'ws:sess:'`, `` `bos:ops:alert-since:${rule}` ``); templated parts end it. */
const PREFIX_LITERAL = /^(?:ws|pt|bos|dl|bull):[a-z0-9-][a-z0-9:-]*/;

/** Read actual literals, not quoted examples in comments (such as the login cookie's encryption label). */
function prefixLiterals(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const prefixes: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
      const prefix = PREFIX_LITERAL.exec(node.text)?.[0];
      if (prefix !== undefined) prefixes.push(prefix);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return prefixes;
}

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

  it('finds string and template key literals, but not examples in comments', () => {
    const text =
      "// `ws:login` is an encryption label\nconst key = 'ws:sess:'; const other = `pt:oidc:used:${state}`;";
    expect(prefixLiterals('sample.ts', text)).toEqual(['ws:sess:', 'pt:oidc:used:']);
  });

  it('every key prefix literal in a file that talks to Valkey is listed', () => {
    const listed = new Set(CACHE_KEY_INVENTORY.map((row) => row.prefix));
    const unlisted = Object.keys(KEY_FILES).flatMap((file) =>
      prefixLiterals(file, readFileSync(join(ROOT, file), 'utf8'))
        .filter((prefix) => !listed.has(prefix))
        .map((prefix) => `${file}: ${prefix}`),
    );
    expect(unlisted, 'prefix literals missing from CACHE_KEY_INVENTORY').toEqual([]);
  });
});
