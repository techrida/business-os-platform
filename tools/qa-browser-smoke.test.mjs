// Run: node --test tools/qa-browser-smoke.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { SMOKE_JOBS } from './qa-shards.mjs';

const config = readFileSync(
  new URL('../apps/workspace/playwright.config.ts', import.meta.url),
  'utf8',
);
const count = (text, needle) => text.split(needle).length - 1;

test('the smoke projects run the 10-flow smoke spec in firefox and webkit, report only', () => {
  for (const [project, device] of [
    ['firefox-smoke', 'Desktop Firefox'],
    ['webkit-smoke', 'Desktop Safari'],
  ]) {
    const name = `name: '${project}'`;
    assert.equal(count(config, name), 1);
    assert.equal(count(config, `devices['${device}']`), 1);
    assert.ok(config.includes(`selected.includes('${project}')`));
    const projectText = config.slice(config.indexOf(name) + name.length).split("name: '")[0];
    assert.doesNotMatch(projectText, /\.\.\.common/);
  }
  assert.equal(count(config, "testMatch: ['p7/platform/browser-smoke.spec.ts']"), 2);
  assert.equal(count(config, 'ignoreHTTPSErrors: true'), 1);
  assert.equal(count(config, 'ignoreHTTPSErrors: false'), 1);
  const spec = readFileSync(
    new URL('../apps/workspace/e2e/p7/platform/browser-smoke.spec.ts', import.meta.url),
    'utf8',
  );
  assert.equal([...spec.matchAll(/^\s*test\(\s*'browser smoke: /gm)].length, 10);
  assert.doesNotMatch(spec, /test\.skip|test\.only|browserName/);
});

test('the smoke job ids, projects and browsers agree across the matrix, the workflow and the config', () => {
  const workflow = readFileSync(new URL('../.github/workflows/qa.yml', import.meta.url), 'utf8');
  assert.deepEqual(
    SMOKE_JOBS.map((job) => job.id),
    ['firefox', 'webkit'],
  );
  for (const job of SMOKE_JOBS) {
    assert.equal(job.project, `${job.id}-smoke`);
    assert.ok(config.includes(`name: '${job.project}'`));
    assert.equal(job.browser, job.id);
    assert.equal(job.mode, 'smoke');
    assert.equal(job.ws, true);
    assert.equal(job.portal, false);
    assert.equal(job.shard, '1/1');
  }
  assert.ok(workflow.includes('BROWSER: ${{ matrix.browser }}'));
  assert.ok(workflow.includes('PROJECT: ${{ matrix.project }}'));
  // Its own job reads the matrix built from SMOKE_JOBS, never a `smoke` entry of the blocking workspace matrix.
  assert.ok(workflow.includes('matrix: ${{ fromJSON(needs.changes.outputs.qa-smoke-matrix) }}'));
  assert.ok(workflow.includes('name: qa smoke ${{ matrix.id }}'));
});
