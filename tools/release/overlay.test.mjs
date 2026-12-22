import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildReleaseOverlay,
  imageRepo,
  imagesList,
  isValidTag,
  prodServiceNames,
  stagedPinViolations,
  validateDigests,
  verifyPinnedModel,
  expectedPins,
} from './lib.mjs';

const hex = (c) => c.repeat(64);
const DIGESTS = {
  api: `sha256:${hex('a')}`,
  workspace: `sha256:${hex('b')}`,
  portal: `sha256:${hex('c')}`,
  docs: `sha256:${hex('2')}`,
  postgres: `sha256:${hex('d')}`,
  'zitadel-login': `sha256:${hex('e')}`,
  'seed-zitadel': `sha256:${hex('f')}`,
  caddy: `sha256:${hex('1')}`,
};
const OPTS = { registry: 'ghcr.io/techrida', tag: 'v1.2.3', commit: 'abc123' };

const model = () => ({
  services: {
    api: { image: 'bos/api:${BOS_IMAGE_TAG:-dev}', pull_policy: 'never' },
    worker: { image: 'bos/api:${BOS_IMAGE_TAG:-dev}', pull_policy: 'never' },
    workspace: { image: 'bos/workspace:${BOS_IMAGE_TAG:-dev}', pull_policy: 'never' },
    portal: { image: 'bos/portal:${BOS_IMAGE_TAG:-dev}', pull_policy: 'never' },
    docs: { image: 'bos/docs:${BOS_IMAGE_TAG:-dev}', pull_policy: 'never' },
    postgres: { image: 'bos/postgres:16', build: { context: '../postgres' } },
    'restore-drill': { image: 'bos/postgres:16' },
    'zitadel-login': {
      image: 'bos/zitadel-login:${BOS_IMAGE_TAG:-dev}',
      build: { context: '../..' },
      pull_policy: 'never',
    },
    caddy: { image: 'caddy:2.11-alpine@sha256:' + hex('f') },
    'seed-zitadel': { image: 'bos/seed:dev', build: { context: '../..' } },
  },
});

// Parse the hand-written overlay back into { service: { image, build, pull_policy } }.
function parseOverlay(text) {
  const out = {};
  let cur = null;
  for (const line of text.split('\n')) {
    let m = /^ {2}([a-z0-9-]+):$/.exec(line);
    if (m) {
      cur = out[m[1]] = {};
      continue;
    }
    m = /^ {4}([a-z_]+): (.*)$/.exec(line);
    if (m && cur) cur[m[1]] = m[2];
  }
  return out;
}

test('every mapped prod-set service is pinned by digest, build reset, pull_policy missing', () => {
  const { text, violations } = buildReleaseOverlay(model(), DIGESTS, OPTS);
  assert.deepEqual(violations, []);
  const svcs = parseOverlay(text);
  assert.deepEqual(Object.keys(svcs).sort(), [
    'api',
    'docs',
    'portal',
    'postgres',
    'restore-drill',
    'worker',
    'workspace',
    'zitadel-login',
  ]);
  assert.equal(svcs.api.image, `ghcr.io/techrida/bos-api@${DIGESTS.api}`);
  assert.equal(svcs.worker.image, `ghcr.io/techrida/bos-api@${DIGESTS.api}`);
  assert.equal(svcs['restore-drill'].image, `ghcr.io/techrida/bos-postgres@${DIGESTS.postgres}`);
  assert.equal(
    svcs['zitadel-login'].image,
    `ghcr.io/techrida/bos-zitadel-login@${DIGESTS['zitadel-login']}`,
  );
  for (const [name, s] of Object.entries(svcs)) {
    assert.match(s.image, /@sha256:[0-9a-f]{64}$/, name);
    assert.equal(s.build, '!reset null', name);
    assert.equal(s.pull_policy, 'missing', name);
  }
  assert.doesNotMatch(text, /never/);
  assert.match(
    text,
    /^# Generated .*Do not edit\.\n# Release v1\.2\.3 from source commit abc123\./,
  );
});

test('caddy (third-party, pinned upstream) and dev-only services are not in the overlay', () => {
  const svcs = parseOverlay(buildReleaseOverlay(model(), DIGESTS, OPTS).text);
  assert.equal(svcs.caddy, undefined);
  assert.equal(svcs['seed-zitadel'], undefined);
  assert.ok(!prodServiceNames(model()).includes('seed-zitadel'));
});

test('a prod-set service with build: but no image mapping is a violation', () => {
  const m = model();
  m.services.reports = { image: 'acme/reports:1', build: { context: '../reports' } };
  const { violations } = buildReleaseOverlay(m, DIGESTS, OPTS);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /service reports: .*no image mapping/);
});

test('a prod-set bos/* image not in the map is a violation', () => {
  const m = model();
  m.services.billing = { image: 'bos/billing:${BOS_IMAGE_TAG:-dev}' };
  const { violations } = buildReleaseOverlay(m, DIGESTS, OPTS);
  assert.deepEqual(violations, [
    'service billing: image "bos/billing:${BOS_IMAGE_TAG:-dev}" has no image mapping',
  ]);
});

test('imageRepo strips tags, interpolated tags and digests', () => {
  assert.equal(imageRepo('bos/api:${BOS_IMAGE_TAG:-dev}'), 'bos/api');
  assert.equal(imageRepo('bos/postgres:16'), 'bos/postgres');
  assert.equal(imageRepo('bos/postgres'), 'bos/postgres');
  assert.equal(
    imageRepo('ghcr.io/zitadel/zitadel:v4@sha256:' + hex('1')),
    'ghcr.io/zitadel/zitadel',
  );
  assert.equal(imageRepo('localhost:5000/bos/api:1'), 'localhost:5000/bos/api');
});

test('verifyPinnedModel flags a staged model that kept build or pull_policy never', () => {
  const pins = expectedPins(model(), DIGESTS, OPTS.registry);
  const ok = {
    services: Object.fromEntries(
      Object.entries(pins).map(([n, ref]) => [n, { image: ref, pull_policy: 'missing' }]),
    ),
  };
  assert.deepEqual(verifyPinnedModel(ok, pins), []);
  ok.services.api.pull_policy = 'never';
  ok.services.postgres.build = { context: '.' };
  const v = verifyPinnedModel(ok, pins);
  assert.equal(v.length, 2);
  assert.match(v.join('\n'), /api pull_policy is "never"/);
  assert.match(v.join('\n'), /postgres still has build/);
});

test('staged pin check: every prod-set image pinned by digest, no build, every built image used', () => {
  const REG = 'ghcr.io/techrida';
  const ref = (n) => `${REG}/bos-${n}@${DIGESTS[n]}`;
  const staged = {
    services: {
      api: { image: ref('api') },
      workspace: { image: ref('workspace') },
      portal: { image: ref('portal') },
      docs: { image: ref('docs') },
      postgres: { image: ref('postgres') },
      'zitadel-login': { image: ref('zitadel-login') },
      'bootstrap-prod': { image: ref('seed-zitadel') },
      caddy: { image: ref('caddy') },
      // Dev-only services are banned elsewhere; they are not part of this check.
      k6: { image: 'grafana/k6' },
    },
  };
  assert.deepEqual(stagedPinViolations(staged, REG), []);

  // Not derived from the image map: an interpolated registry with no digest and no build is still caught.
  staged.services.legacy = { image: '${REG:-bos}/api:1' };
  staged.services.reports = { image: 'acme/reports:1', build: { context: '.' } };
  staged.services['bootstrap-prod'] = { image: `node:24@sha256:${hex('8')}` };
  assert.deepEqual(stagedPinViolations(staged, REG), [
    'staged bundle: service legacy image "${REG:-bos}/api:1" is not pinned by @sha256: digest',
    'staged bundle: service reports image "acme/reports:1" is not pinned by @sha256: digest',
    'staged bundle: service reports has build:',
    'image seed-zitadel is built but no prod service uses it',
  ]);

  // Only a dev-only service runs the image: it is still unused by the prod set.
  staged.services['seed-zitadel'] = { image: ref('seed-zitadel') };
  assert.match(
    stagedPinViolations(staged, REG).join('\n'),
    /image seed-zitadel is built but no prod service uses it/,
  );
});

test('tag validation', () => {
  for (const t of ['v0.1.0', 'v1.22.333']) assert.ok(isValidTag(t), t);
  for (const t of ['1.2.3', 'v1.2', 'v1.2.3-rc1', 'v1.2.3 ', 'V1.2.3', '', undefined])
    assert.ok(!isValidTag(t), String(t));
});

test('digests validation reports every problem', () => {
  assert.deepEqual(validateDigests(DIGESTS), []);
  const bad = {
    ...DIGESTS,
    portal: 'sha256:abc',
    workspace: `sha256:${'A'.repeat(64)}`,
    extra: DIGESTS.api,
  };
  delete bad.api;
  const v = validateDigests(bad);
  assert.deepEqual(v, [
    'digests: missing key "api"',
    'digests: "portal" is not sha256:<64 lowercase hex>',
    'digests: "workspace" is not sha256:<64 lowercase hex>',
    'digests: unknown key "extra" (not in the image map)',
  ]);
  assert.equal(validateDigests([]).length, 1);
  assert.equal(validateDigests(null).length, 1);
});

test('images list is sorted, one release ref per mapped image', () => {
  assert.deepEqual(imagesList('ghcr.io/techrida', DIGESTS), [
    `ghcr.io/techrida/bos-api@${DIGESTS.api}`,
    `ghcr.io/techrida/bos-caddy@${DIGESTS.caddy}`,
    `ghcr.io/techrida/bos-docs@${DIGESTS.docs}`,
    `ghcr.io/techrida/bos-portal@${DIGESTS.portal}`,
    `ghcr.io/techrida/bos-postgres@${DIGESTS.postgres}`,
    `ghcr.io/techrida/bos-seed-zitadel@${DIGESTS['seed-zitadel']}`,
    `ghcr.io/techrida/bos-workspace@${DIGESTS.workspace}`,
    `ghcr.io/techrida/bos-zitadel-login@${DIGESTS['zitadel-login']}`,
  ]);
});
