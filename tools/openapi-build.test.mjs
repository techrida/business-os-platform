import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

test('T1 an unknown flag exits 2 with the usage line', () => {
  const result = spawnSync(process.execPath, ['tools/openapi/build.mjs', '--nope'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /openapi: usage: node tools\/openapi\/build\.mjs \[--check\]/);
});
