// Policy test: the P7 train workflows (unit-check.yml, train-check.yml) stay one free job each, safe for a public repo,
// and in step with ci.yml.
// Run: node --test tools/policy/train-workflows.test.mjs
//
// They share the organization's 20-job limit with the checkpoint ci, qa and codeql runs, so a second job or a larger
// runner would queue the checkpoint. pull_request_target would run pull request code with a write token.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const ci = read('.github/workflows/ci.yml');
const unit = read('.github/workflows/unit-check.yml');
const train = read('.github/workflows/train-check.yml');

const jobsOf = (source) =>
  [...source.slice(source.indexOf('\njobs:')).matchAll(/\n {2}([\w-]+):\n/g)].map((m) => m[1]);
const pins = (source) =>
  new Set([...source.matchAll(/uses: ([\w./-]+@[0-9a-f]{40})/g)].map((m) => m[1]));
const publicRepoLine = (source) =>
  source
    .split('\n')
    .find((line) => line.includes('tools/check-public-repo.mjs'))
    ?.trim();

for (const [name, source] of [
  ['unit-check', unit],
  ['train-check', train],
]) {
  test(`${name}.yml: one job on a standard runner, read-only token, no pull_request_target`, () => {
    assert.equal(jobsOf(source).length, 1);
    assert.deepEqual(
      [...source.matchAll(/runs-on: (.+)/g)].map((m) => m[1]),
      ['ubuntu-24.04'],
    );
    assert.match(source, /\npermissions:\n {2}contents: read\n/);
    assert.doesNotMatch(source, /pull_request_target|write-all|: write/);
  });

  test(`${name}.yml: every action is pinned to a SHA ci.yml already uses`, () => {
    const used = pins(source);
    assert.ok(used.size > 0);
    assert.equal(
      source.match(/uses: /g).length,
      [...source.matchAll(/uses: [\w./-]+@[0-9a-f]{40} #/g)].length,
    );
    for (const pin of used) assert.ok(pins(ci).has(pin), `${pin} is not a ci.yml pin`);
  });

  test(`${name}.yml: runs the same node tools suites and public-repo check as ci.yml`, () => {
    assert.equal(
      publicRepoLine(source).replace(/^run: /, ''),
      publicRepoLine(ci).replace(/^run: /, ''),
    );
  });
}

test('unit-check.yml: pull requests into the train only, drafts skipped, a newer push cancels', () => {
  assert.match(
    unit,
    /\n {2}pull_request:\n {4}branches: \[kuu\/p7-train\]\n {4}types: \[opened, synchronize, reopened, ready_for_review\]\n/,
  );
  assert.match(unit, /if: \$\{\{ !github\.event\.pull_request\.draft \}\}/);
  assert.match(
    unit,
    /group: unit-check-\$\{\{ github\.event\.pull_request\.number \}\}\n {2}cancel-in-progress: true/,
  );
});

test('train-check.yml: pushes to the train only, runs queue instead of cancelling', () => {
  assert.match(train, /\n {2}push:\n {4}branches: \[kuu\/p7-train\]\n/);
  assert.match(train, /group: train-check\n {2}cancel-in-progress: false/);
});
