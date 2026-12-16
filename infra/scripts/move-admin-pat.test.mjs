// Run: node --test infra/scripts/move-admin-pat.test.mjs
// move-admin-pat.sh moves the admin token between volumes with one container from a digest-pinned node image.
// W1A-4: a host that never built the seed image has no copy of that image, so the run must be allowed to pull it.
// The pin itself must stay the image the api Dockerfile builds on, so the pull fetches what the stack already uses.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const repoRoot = path.join(import.meta.dirname, '..', '..');
const script = fs.readFileSync(
  path.join(repoRoot, 'infra', 'scripts', 'move-admin-pat.sh'),
  'utf8',
);

test('the admin-token move pulls its pinned image when the host does not have it', () => {
  assert.match(script, /docker run --rm --pull=missing /);
  assert.doesNotMatch(script, /--pull=never/);
});

test('the admin-token move uses the same node image as the api Dockerfile', () => {
  const pin = script.match(/node:24-bookworm-slim@sha256:[0-9a-f]{64}/);
  assert.ok(pin, 'the script names a digest-pinned node image');
  const dockerfile = fs.readFileSync(path.join(repoRoot, 'apps', 'api', 'Dockerfile'), 'utf8');
  const arg = dockerfile.match(/^ARG NODE_IMAGE=(\S+)$/m);
  assert.ok(arg, 'apps/api/Dockerfile sets ARG NODE_IMAGE');
  assert.equal(pin[0], arg[1], 'the script pulls the image the api builds on');
});
