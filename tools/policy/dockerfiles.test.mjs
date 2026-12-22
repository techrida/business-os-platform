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
  'apps/docs/Dockerfile',
];

test('the app images define no health check of their own', () => {
  for (const file of APP_DOCKERFILES) {
    assert.doesNotMatch(read(file), /^HEALTHCHECK\b/m, `${file} has a HEALTHCHECK`);
  }
  const compose = read('infra/compose/compose.yaml');
  for (const service of ['api', 'worker', 'workspace', 'portal', 'docs']) {
    const start = compose.search(new RegExp(`^  ${service}:$`, 'm'));
    assert.ok(start >= 0, `compose.yaml has no service ${service}`);
    const rest = compose.slice(start + 1);
    const next = rest.search(/^ {2}\S/m);
    const block = next < 0 ? rest : rest.slice(0, next);
    assert.match(block, /^ {4}healthcheck:/m, `compose service ${service} has no healthcheck`);
  }
});

test('the app images run on the distroless base as uid 1000', () => {
  for (const file of APP_DOCKERFILES) {
    const text = read(file);
    const froms = [...text.matchAll(/^FROM (\S+)/gm)];
    const last = froms.at(-1);
    assert.ok(last, `${file} has no FROM`);
    // `FROM ${RUNTIME_IMAGE}` is resolved from the ARG's default.
    const ref = last[1].replace(/^\$\{(\w+)\}$/, (_, name) => {
      const arg = new RegExp(`^ARG ${name}=(\\S+)$`, 'm').exec(text);
      assert.ok(arg, `${file}: ARG ${name} has no default`);
      return arg[1];
    });
    assert.ok(ref.includes('gcr.io/distroless/nodejs24-debian12'), `${file} runs on ${ref}`);
    assert.ok(ref.includes('@sha256:'), `${file}: the runtime base is not pinned by digest`);
    const runtime = text.slice(last.index);
    for (const part of ['USER 1000:1000', 'ENTRYPOINT []', 'PATH=/nodejs/bin']) {
      assert.ok(runtime.includes(part), `${file}: the runtime stage lacks ${part}`);
    }
    assert.ok(!text.includes('--chown=node:node'), `${file} still chowns to the node user`);
  }
});
