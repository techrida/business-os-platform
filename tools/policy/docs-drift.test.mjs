// Policy test: docs that describe the current stack agree with the code and pins they describe.
// Run: node --test tools/policy/docs-drift.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('docs about the running stack name only the ZITADEL release compose.yaml pins', () => {
  const pinned = /ghcr\.io\/zitadel\/zitadel:(v\d+\.\d+\.\d+)@/.exec(
    read('infra/compose/compose.yaml'),
  )?.[1];
  assert.ok(pinned, 'compose.yaml pins a ghcr.io/zitadel/zitadel:vX.Y.Z image');
  // Release notes (tools/release/manual-steps) name older releases on purpose and are not listed here.
  for (const doc of ['README.md', 'docs/architecture.md', 'infra/login/README.md']) {
    const versions = new Set(
      [...read(doc).matchAll(/ZITADEL(?: Login V2)? (v\d+\.\d+\.\d+)/g)].map((m) => m[1]),
    );
    assert.ok(versions.size > 0, `${doc} names the ZITADEL release`);
    assert.deepEqual([...versions], [pinned], `${doc} names ${[...versions].join(', ')}`);
  }
});

test('the portal and workspace use the same documented end-session URL builder', () => {
  // The shared implementation is the single source of truth for the logout behavior.
  const shared = read('packages/bff-core/src/oidc-client.ts');
  const block = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s+async function endSessionUrl\(/.exec(
    shared,
  )?.[1];
  assert.ok(block, 'the shared endSessionUrl has a doc comment directly above it');
  assert.match(block, /idTokenHint/);
  for (const app of ['portal', 'workspace']) {
    const src = read(`apps/${app}/src/lib/oidc.ts`);
    assert.match(src, /import \{ createOidcClient \} from '@bos\/bff-core'/);
    assert.match(src, /const client = createOidcClient\(/);
    assert.match(src, /export const \{[^}]*\bendSessionUrl\b[^}]*\} = client;/);
  }
});

test('getting-started lists every package pnpm build compiles, each after the packages it depends on', () => {
  const sentence = read('docs/getting-started.md')
    .split('\n')
    .find((line) => line.startsWith('`pnpm build` compiles '));
  assert.ok(sentence, 'docs/getting-started.md says what `pnpm build` compiles');
  const listed = [...sentence.matchAll(/`(@bos\/[a-z0-9-]+)`/g)].map((m) => m[1]);

  // The `packages:` list of pnpm-workspace.yaml, each entry a `<dir>/*` pattern (anything else fails loudly).
  const workspace = read('pnpm-workspace.yaml').split('\n');
  const from = workspace.indexOf('packages:');
  assert.ok(from >= 0, 'pnpm-workspace.yaml has a packages: list');
  const patterns = [];
  for (const line of workspace.slice(from + 1)) {
    const m = /^\s+-\s+['"]?([^'"\s]+)['"]?\s*$/.exec(line);
    if (!m) break;
    patterns.push(m[1]);
  }
  assert.ok(patterns.length > 0, 'pnpm-workspace.yaml lists package patterns');
  const dirs = patterns.map((p) => {
    assert.match(p, /^[a-z0-9-]+\/\*$/, `unsupported workspace pattern ${p}`);
    return p.slice(0, -2);
  });
  const manifests = dirs.flatMap((dir) =>
    readdirSync(new URL(`../../${dir}/`, import.meta.url), { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() &&
          existsSync(new URL(`../../${dir}/${e.name}/package.json`, import.meta.url)),
      )
      .map((e) => JSON.parse(read(`${dir}/${e.name}/package.json`))),
  );
  const built = manifests.filter((m) => m.scripts?.build);
  assert.deepEqual([...listed].sort(), built.map((m) => m.name).sort());

  for (const m of built) {
    const deps = Object.keys({ ...m.dependencies, ...m.devDependencies }).filter((d) =>
      listed.includes(d),
    );
    for (const d of deps)
      assert.ok(listed.indexOf(d) < listed.indexOf(m.name), `${m.name} is listed after ${d}`);
  }
});
