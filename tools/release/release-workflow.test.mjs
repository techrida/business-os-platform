// Run: node --test tools/release/release-workflow.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const workflow = fs.readFileSync(
  new URL('../../.github/workflows/release.yml', import.meta.url),
  'utf8',
);

test('the release tag pattern accepts v0.5.<n>, v0.7.<n> and v0.8.<n> and nothing else', () => {
  const match = workflow.match(/^\s+release_re='([^']+)'$/m);
  assert.ok(match, 'verify defines a release tag pattern');
  const releaseRe = new RegExp(match[1]);
  for (const tag of ['v0.5.9', 'v0.7.0', 'v0.7.12', 'v0.8.0', 'v0.8.3'])
    assert.match(tag, releaseRe);
  for (const tag of ['v0.6.0', 'v0.9.0', 'v1.0.0', 'v0.8.0-rc', 'v0.8', '0.8.0', 'v0.8.0 '])
    assert.doesNotMatch(tag, releaseRe);
  assert.equal(
    (workflow.match(/tags: \['v0\.5\.\*', 'v0\.7\.\*', 'v0\.8\.\*'\]/g) ?? []).length,
    1,
  );
});

test('the dry run names its tag in the summary and its input text lists both lines', () => {
  assert.ok(
    workflow.includes(
      'Only a valid v0.5.<n>, v0.7.<n> or v0.8.<n> is used; anything else becomes v0.0.0.',
    ),
  );
  assert.ok(
    workflow.includes(
      'printf \'### Release %s\\n\\nDry run: %s. Previous release: %s.\\n\' "$tag" "$dry_run" "$prev_tag" >> "$GITHUB_STEP_SUMMARY"',
    ),
  );
  assert.doesNotMatch(workflow, /dry run: the version input is not v0\.5\.<n>; using v0\.0\.0/);
});

test('a tag run attests every file of SHA256SUMS; no other job can sign', () => {
  const publishStart = workflow.indexOf('\n  publish:');
  assert.ok(publishStart >= 0, 'the workflow has a publish job');
  const publish = workflow.slice(publishStart);
  for (const text of [
    'id-token: write',
    'attestations: write',
    'uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2',
    'subject-checksums: out/SHA256SUMS',
    "if: ${{ needs.verify.outputs.dry_run != 'true' }}",
  ]) {
    assert.ok(publish.includes(text), `publish contains ${text}`);
  }
  const attestAt = publish.indexOf('- name: Attest the bundle files');
  const releaseAt = publish.indexOf('- name: Publish GitHub release');
  assert.ok(attestAt >= 0 && attestAt < releaseAt, 'the bundle is attested before publishing');
  const beforePublish = workflow.slice(0, publishStart);
  assert.doesNotMatch(beforePublish, /^\s*id-token:/m);
  assert.doesNotMatch(beforePublish, /^\s*attestations:/m);
});

test('a tag run refuses notes whose security checklist is not filled; a dry run warns', () => {
  const bundleStart = workflow.indexOf('\n  bundle:');
  const publishStart = workflow.indexOf('\n  publish:');
  assert.ok(bundleStart >= 0 && publishStart > bundleStart, 'the workflow has a bundle job');
  const bundle = workflow.slice(bundleStart, publishStart);
  const buildAt = bundle.indexOf('- name: Build the bundle');
  const refuseAt = bundle.indexOf('- name: Refuse unfinished release notes');
  assert.ok(buildAt >= 0 && refuseAt > buildAt, 'the notes check follows bundle generation');
  assert.ok(
    bundle.includes(
      'grep -Eq \'^- Security checklist \\(OWASP ASVS Level 2\\): not filled\' "$notes"; then',
    ),
  );
  assert.ok(bundle.includes('exit 1'));
  assert.ok(bundle.includes('::warning::'));
  assert.ok(bundle.includes('DRY_RUN: ${{ needs.verify.outputs.dry_run }}'));
});
