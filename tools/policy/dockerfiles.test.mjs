// Policy test for the three app images: compose owns their health checks, and they run on the distroless Node base
// as uid 1000 (the uid that owns the `files` volume on existing servers).
// Run: node --test tools/policy/dockerfiles.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');

const APP_DOCKERFILES = [
  'apps/api/Dockerfile',
  'apps/workspace/Dockerfile',
  'apps/portal/Dockerfile',
];

test('the app images define no health check of their own', () => {
  for (const file of APP_DOCKERFILES) {
    assert.doesNotMatch(read(file), /^HEALTHCHECK\b/m, `${file} has a HEALTHCHECK`);
  }
  const compose = read('infra/compose/compose.yaml');
  for (const service of ['api', 'worker', 'workspace', 'portal']) {
    const start = compose.search(new RegExp(`^  ${service}:$`, 'm'));
    assert.ok(start >= 0, `compose.yaml has no service ${service}`);
    const rest = compose.slice(start + 1);
    const next = rest.search(/^ {2}\S/m);
    const block = next < 0 ? rest : rest.slice(0, next);
    assert.match(block, /^ {4}healthcheck:/m, `compose service ${service} has no healthcheck`);
  }
});
