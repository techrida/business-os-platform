// Run: node --test tools/qa-browser-smoke.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const config = readFileSync(new URL('../apps/workspace/playwright.config.ts', import.meta.url), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;

test('the smoke projects run the 10-flow smoke spec in firefox and webkit, report only', () => {
  for (const [project, device] of [['firefox-smoke', 'Desktop Firefox'], ['webkit-smoke', 'Desktop Safari']]) {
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
  const spec = readFileSync(new URL('../apps/workspace/e2e/p7/platform/browser-smoke.spec.ts', import.meta.url), 'utf8');
  assert.equal([...spec.matchAll(/^\s*test\(\s*'browser smoke: /gm)].length, 10);
  assert.doesNotMatch(spec, /test\.skip|test\.only|browserName/);
});
