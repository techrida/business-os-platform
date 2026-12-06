// Policy test (X-G08): the Valkey users valkey-start.sh writes, and what each may touch on a real Valkey.
// Run: node --test tools/policy/valkey-acl.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../infra/valkey/valkey-start.sh', import.meta.url));

const VALUES = {
  valkey_password: '1'.repeat(64),
  valkey_api_password: '2'.repeat(64),
  valkey_worker_password: '3'.repeat(64),
  valkey_workspace_password: '4'.repeat(64),
  valkey_portal_password: '5'.repeat(64),
};

function secretsDir(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bos-valkey-acl-'));
  for (const [name, value] of Object.entries({ ...VALUES, ...overrides })) {
    if (value !== undefined) writeFileSync(join(dir, name), value);
  }
  return dir;
}

function run(role, env) {
  return spawnSync('sh', [script, role], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  });
}

function dryRun(role, overrides) {
  const dir = secretsDir(overrides);
  try {
    return run(role, { VALKEY_START_DRY_RUN: '1', VALKEY_START_SECRETS_DIR: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const v = VALUES;
const MAIN_LINES = [
  `requirepass ${v.valkey_password}`,
  `user bos-api on resetpass >${v.valkey_api_password} resetkeys ~bull:* ~bos:* ~t:* ~dl:* resetchannels &bull:* &bos:* nocommands +@all -@dangerous +info`,
  `user bos-worker on resetpass >${v.valkey_worker_password} resetkeys ~bull:* ~bos:* ~t:* ~dl:* resetchannels &bull:* &bos:* nocommands +@all -@dangerous +info`,
  `user bos-workspace on resetpass >${v.valkey_workspace_password} resetkeys ~ws:* ~bos:sessions:* ~bos:sess-revoked:* %R~bos:sign-out:* %R~bos:valkey-instance resetchannels nocommands +@all -@dangerous +info`,
  `user bos-portal on resetpass >${v.valkey_portal_password} resetkeys ~pt:* ~bos:sessions:* ~bos:sess-revoked:* %R~bos:sign-out:* %R~bos:valkey-instance resetchannels nocommands +@all -@dangerous +info`,
];
const OIDC_LINES = [
  `requirepass ${v.valkey_password}`,
  `user bos-workspace on resetpass >${v.valkey_workspace_password} resetkeys ~ws:* resetchannels nocommands +@all -@dangerous +info`,
  `user bos-portal on resetpass >${v.valkey_portal_password} resetkeys ~pt:* resetchannels nocommands +@all -@dangerous +info`,
];

const lines = (out) => out.split('\n').filter((l) => l !== '');

test('S1 role main writes requirepass and the four app users', () => {
  const r = dryRun('main');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.stdout), MAIN_LINES);
});

test('S2 role oidc writes requirepass and only the two web app users', () => {
  const r = dryRun('oidc');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.stdout), OIDC_LINES);
  assert.doesNotMatch(r.stdout, /bos-api/);
  assert.doesNotMatch(r.stdout, /bos-worker/);
});

test('S3 an empty or missing password file stops the start and names the key, never a value', () => {
  for (const worker of ['', undefined]) {
    const r = dryRun('main', { valkey_worker_password: worker });
    assert.equal(r.status, 1, `worker password ${worker === '' ? 'empty' : 'missing'}`);
    assert.match(r.stderr, /valkey_worker_password is empty/);
    assert.match(r.stderr, /VALKEY_WORKER_PASSWORD/);
    for (const [name, value] of Object.entries(VALUES)) {
      if (name === 'valkey_worker_password') continue;
      assert.ok(!r.stderr.includes(value), `stderr holds the ${name} value`);
      assert.ok(!r.stdout.includes(value), `stdout holds the ${name} value`);
    }
  }
});

test('S4 a per-service password that is not lowercase hex is refused', () => {
  const r = dryRun('main', { valkey_portal_password: 'abc def' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /valkey_portal_password must be lowercase hex/);
});

test('S5 a dry run without a secrets folder refuses, so it never prints real secrets', () => {
  const r = run('main', { VALKEY_START_DRY_RUN: '1' });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
});

test('S6 an unknown role is refused', () => {
  const dir = secretsDir();
  try {
    const r = run('queue', { VALKEY_START_DRY_RUN: '1', VALKEY_START_SECRETS_DIR: dir });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /usage/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
