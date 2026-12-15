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

test('the dry run names its tag in the summary and its input text lists both lines', () => {
  assert.ok(
    workflow.includes(
      'Only a valid v0.5.<n> or v0.7.<n> is used; anything else becomes v0.0.0.',
    ),
  );
  assert.ok(
    workflow.includes(
      'printf \'### Release %s\\n\\nDry run: %s. Previous release: %s.\\n\' "$tag" "$dry_run" "$prev_tag" >> "$GITHUB_STEP_SUMMARY"',
    ),
  );
  assert.doesNotMatch(
    workflow,
    /dry run: the version input is not v0\.5\.<n>; using v0\.0\.0/,
  );
});
