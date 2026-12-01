// Run: node --test infra/scripts/bos-dc.test.mjs
// bos-dc.sh in a temp bundle layout (<tmp>/scripts/bos-dc.sh beside <tmp>/compose/compose.release.yaml), with a fake
// docker on PATH. The fake answers `docker compose version --short` from FAKE_COMPOSE_VERSION (exit status from
// FAKE_COMPOSE_VERSION_STATUS) and logs every other call, so a refusal shows up as an empty log.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'bos-dc.sh');

function run(version, { status = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bos-dc-'));
  try {
    const bin = join(dir, 'bin');
    const log = join(dir, 'docker.log');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'docker'),
      `#!/usr/bin/env bash
if [ "$*" = 'compose version --short' ]; then
  printf '%s' "$FAKE_COMPOSE_VERSION"
  exit "$FAKE_COMPOSE_VERSION_STATUS"
fi
echo "$*" >>'${log}'
`,
      { mode: 0o755 },
    );
    const copy = join(dir, 'scripts', 'bos-dc.sh');
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(script, copy);
    chmodSync(copy, 0o755);
    mkdirSync(join(dir, 'compose'));
    writeFileSync(join(dir, 'compose', 'compose.release.yaml'), 'services: {}\n');
    const envFile = join(dir, 'bos.env');
    writeFileSync(envFile, 'ENTRY_HOST=bos.example.invalid\n', { mode: 0o600 });
    const r = spawnSync('bash', [copy, '--profile', 'core', 'ps'], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        BOS_ENV_FILE: envFile,
        FAKE_COMPOSE_VERSION: version,
        FAKE_COMPOSE_VERSION_STATUS: String(status),
      },
      encoding: 'utf8',
    });
    return { ...r, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('bos-dc.sh refuses Docker Compose older than 2.24.4, which cannot read the overlays', () => {
  for (const v of ['2.24.3', '2.24.0', '2.20.2', '1.29.2', '2.24.4-rc.1', '2.24.4-rc1']) {
    const r = run(`${v}\n`);
    assert.equal(r.status, 2, `${v}: ${r.stderr}`);
    assert.match(r.stderr, /2\.24\.4/, v);
    assert.ok(r.stderr.includes(v), `${v}: the message names the version found`);
    assert.deepEqual(r.calls, [], `${v}: compose never runs`);
  }
});

test('bos-dc.sh runs on Docker Compose 2.24.4 and newer, with or without a v prefix or a build suffix', () => {
  for (const v of [
    '2.24.4',
    '2.24.10',
    '2.25.0',
    'v2.29.1',
    '2.40.3+ds1-0ubuntu1',
    '2.27.1+ds1-0ubuntu1~24.04.1',
    '3.0.0',
    '2.24.5-rc.1',
  ]) {
    const r = run(`${v}\n`);
    assert.equal(r.status, 0, `${v}: ${r.stderr}`);
    assert.equal(r.calls.length, 1, v);
    assert.match(r.calls[0], / --profile core ps$/, v);
  }
});

test('bos-dc.sh refuses a Compose version it cannot read, or a failing version command', () => {
  for (const [v, status] of [
    ['garbage\n', 0],
    ['', 0],
    ['2.24\n', 0],
    ['2.30.0\n', 1],
  ]) {
    const r = run(v, { status });
    assert.equal(r.status, 2, `${JSON.stringify(v)}: ${r.stderr}`);
    assert.match(r.stderr, /docker compose version/, JSON.stringify(v));
    assert.deepEqual(r.calls, [], `${JSON.stringify(v)}: compose never runs`);
  }
});
