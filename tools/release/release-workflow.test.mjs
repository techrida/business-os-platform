// Run: node --test tools/release/release-workflow.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const workflow = fs.readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');

test('the release tag pattern accepts v0.5.<n> and v0.7.<n> and nothing else', () => {
  const match = workflow.match(/^\s+release_re='([^']+)'$/m);
  assert.ok(match, 'verify defines a release tag pattern');
  const releaseRe = new RegExp(match[1]);
  for (const tag of ['v0.5.9', 'v0.7.0', 'v0.7.12']) assert.match(tag, releaseRe);
  for (const tag of ['v0.6.0', 'v0.8.0', 'v1.0.0', 'v0.7.0-rc', 'v0.7', '0.7.0', 'v0.7.0 '])
    assert.doesNotMatch(tag, releaseRe);
  assert.equal((workflow.match(/tags: \['v0\.5\.\*', 'v0\.7\.\*'\]/g) ?? []).length, 1);
});
