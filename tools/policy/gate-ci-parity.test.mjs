// Policy test: the local gate (tools/gate.sh) runs the same `node --test` suites as CI's public-repo check.
// Run: node --test tools/policy/gate-ci-parity.test.mjs
//
// Both files say they run the same step. When CI gained suites the gate did not, a local gate pass stopped meaning
// the release, QA and k6 tests passed. This reads the quoted globs from each `node --test` line and compares them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** The quoted globs of the single `node --test ... && node tools/check-public-repo.mjs` command in a file. */
function publicRepoGlobs(path) {
  const lines = read(path)
    .split('\n')
    .filter((line) => /node --test /.test(line) && line.includes('tools/check-public-repo.mjs'));
  assert.equal(
    lines.length,
    1,
    `${path}: expected one public-repo node --test line, found ${lines.length}`,
  );
  const command = lines[0].slice(lines[0].indexOf('node --test '), lines[0].indexOf('&&'));
  const globs = [...command.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(globs.length > 0, `${path}: no quoted globs in ${command}`);
  return globs;
}

test('tools/gate.sh runs every node --test suite the CI public-repo check runs, and no other', () => {
  const gate = publicRepoGlobs('tools/gate.sh');
  const ci = publicRepoGlobs('.github/workflows/ci.yml');
  assert.deepEqual([...gate].sort(), [...ci].sort());
});
