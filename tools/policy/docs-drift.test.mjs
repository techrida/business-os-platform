// Policy test: docs that describe the current stack agree with the code and pins they describe.
// Run: node --test tools/policy/docs-drift.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
