// Run: node --test tools/openapi-build.test.mjs
// The tool's argument handling (X-S10): an unknown flag is a usage error, not a silent write or check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('an unknown flag exits 2 with the usage line', () => {
  const result = spawnSync(process.execPath, ['tools/openapi/build.mjs', '--nope'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.ok(
    result.stderr.includes('openapi: usage: node tools/openapi/build.mjs [--check]'),
    `stderr was: ${result.stderr}`,
  );
});
