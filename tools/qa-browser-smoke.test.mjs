// Run: node --test tools/qa-browser-smoke.test.mjs
// The other-browser smoke is report only: its projects must skip the Chromium launch flags and its spec must stay 10
// short flows with no engine-specific skips.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { SMOKE_JOBS } from './qa-shards.mjs';

const configPath = new URL('../apps/workspace/playwright.config.ts', import.meta.url);
const specPath = new URL(
  '../apps/workspace/e2e/p7/platform/browser-smoke.spec.ts',
  import.meta.url,
);
const workflowPath = new URL('../.github/workflows/qa.yml', import.meta.url);
const count = (text, needle) => text.split(needle).length - 1;

test('the smoke projects run the 10-flow smoke spec in firefox and webkit, report only', () => {
  const config = readFileSync(configPath, 'utf8');
  const spec = readFileSync(specPath, 'utf8');

  assert.equal(count(config, "name: 'firefox-smoke'"), 1);
  assert.equal(count(config, "name: 'webkit-smoke'"), 1);
  assert.equal(count(config, "devices['Desktop Firefox']"), 1);
  assert.equal(count(config, "devices['Desktop Safari']"), 1);
  assert.equal(count(config, "testMatch: ['p7/platform/browser-smoke.spec.ts']"), 2);
  assert.equal(count(config, 'ignoreHTTPSErrors: true'), 1);
  assert.equal(count(config, 'ignoreHTTPSErrors: false'), 1);
  assert.ok(config.includes("selected.includes('firefox-smoke')"));
  assert.ok(config.includes("selected.includes('webkit-smoke')"));

  for (const name of ['firefox-smoke', 'webkit-smoke']) {
    const at = config.indexOf(`name: '${name}'`);
    const block = config.slice(at, config.indexOf("name: '", at + 1));
    assert.ok(!block.includes('...common'), `${name} must not spread the Chromium settings`);
  }

  assert.equal(spec.match(/^\s*test\(\s*'browser smoke: /gm)?.length, 10);
  assert.ok(!spec.includes('test.skip'));
  assert.ok(!spec.includes('test.only'));
  assert.ok(!spec.includes('browserName'));
});

test('the smoke job ids, projects and browsers agree across the matrix, the workflow and the config', () => {
  const config = readFileSync(configPath, 'utf8');
  const workflow = readFileSync(workflowPath, 'utf8');

  assert.deepEqual(
    SMOKE_JOBS.map((job) => job.id),
    ['firefox', 'webkit'],
  );
  for (const job of SMOKE_JOBS) {
    assert.equal(job.mode, 'smoke');
    assert.equal(job.ws, true);
    assert.equal(job.portal, false);
    assert.equal(job.shard, '1/1');
    assert.equal(job.project, `${job.id}-smoke`);
    assert.equal(job.browser, job.id);
    assert.ok(config.includes(`name: '${job.project}'`), job.project);
  }
  assert.ok(workflow.includes('BROWSER: ${{ matrix.browser }}'));
  assert.ok(workflow.includes('PROJECT: ${{ matrix.project }}'));
});
