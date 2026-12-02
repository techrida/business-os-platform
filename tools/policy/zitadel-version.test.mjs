// Policy test (PROD-U5): the ZITADEL server image and the Login V2 source it builds from stay on one release, at or
// above the oldest release without a published advisory that applies to this stack.
// Run: node --test tools/policy/zitadel-version.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// v4.20.8 fixes GHSA-qx3g-qf45-rmvq and GHSA-68mv-8rxc-2rrr (critical) and the Login V2 advisories of 4.20.3-4.20.8.
const MINIMUM = [4, 20, 8];

const compose = readFileSync(new URL('../../infra/compose/compose.yaml', import.meta.url), 'utf8');
const loginDockerfile = readFileSync(
  new URL('../../infra/login/Dockerfile', import.meta.url),
  'utf8',
);

function zitadelImage() {
  const refs = [...compose.matchAll(/^\s*image:\s*(ghcr\.io\/zitadel\/zitadel:\S+)\s*$/gm)].map(
    (m) => m[1],
  );
  assert.equal(
    refs.length,
    1,
    `expected one ghcr.io/zitadel/zitadel image in compose.yaml, found ${refs.length}`,
  );
  const m = /^ghcr\.io\/zitadel\/zitadel:v(\d+)\.(\d+)\.(\d+)@sha256:[0-9a-f]{64}$/.exec(refs[0]);
  assert.ok(m, `zitadel image must be pinned as :vX.Y.Z@sha256:<digest>, got ${refs[0]}`);
  return { ref: refs[0], version: m.slice(1, 4).map(Number) };
}

function loginSourceTag() {
  const m =
    /git clone --depth=1 --branch v(\d+)\.(\d+)\.(\d+) https:\/\/github\.com\/zitadel\/zitadel\.git/.exec(
      loginDockerfile,
    );
  assert.ok(m, 'infra/login/Dockerfile must clone zitadel at a vX.Y.Z tag');
  return m.slice(1, 4).map(Number);
}

const atLeast = (v, min) => {
  for (let i = 0; i < 3; i += 1) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
};

test('zitadel-api runs a ZITADEL release at or above the advisory floor', () => {
  const { ref, version } = zitadelImage();
  assert.ok(atLeast(version, MINIMUM), `${ref} is older than v${MINIMUM.join('.')}`);
});

test('Login V2 is built from the same ZITADEL release as zitadel-api', () => {
  assert.deepEqual(loginSourceTag(), zitadelImage().version);
});

test('the Login V2 build checks the commit of the tag it clones', () => {
  assert.match(loginDockerfile, /test "\$\(git rev-parse HEAD\)" = [0-9a-f]{40}/);
});
