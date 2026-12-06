// backup/backup.sh and backup/restore-drill.sh run from an unpacked release bundle: every compose call goes through
// scripts/bos-dc.sh with the external BOS_ENV_FILE. In a repository checkout they keep using the root .env and
// compose.dev.yaml. Runs the real scripts in a bundle-shaped and a repo-shaped temp dir, against a fake `docker` that
// records its argv and reports postgres as running.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const REPO = path.join(import.meta.dirname, '..', '..');
const COMPOSE_FILES = [
  'compose.yaml',
  'compose.prod.yaml',
  'compose.edge.yaml',
  'compose.release.yaml',
];

let root;
let bundle;
let repo;
let fakeBin;
let callDir;
let envPath;

function put(dir, rel, text, mode = 0o644) {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  fs.chmodSync(p, mode);
}
// The real script with its real mode, when it exists.
function copyReal(rel, dir, destRel) {
  const src = path.join(REPO, rel);
  if (!fs.existsSync(src)) return;
  put(dir, destRel, fs.readFileSync(src), fs.statSync(src).mode & 0o777);
}

before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bos-backup-bundle-')));
  bundle = path.join(root, 'bos-release-v9.9.9');
  for (const f of COMPOSE_FILES) put(bundle, `compose/${f}`, 'services: {}\n');
  copyReal('infra/scripts/bos-dc.sh', bundle, 'scripts/bos-dc.sh');
  copyReal('infra/backup/backup.sh', bundle, 'backup/backup.sh');
  copyReal('infra/backup/restore-drill.sh', bundle, 'backup/restore-drill.sh');

  repo = path.join(root, 'repo');
  for (const f of ['compose.yaml', 'compose.dev.yaml'])
    put(repo, `infra/compose/${f}`, 'services: {}\n');
  put(repo, '.env', 'POSTGRES_PASSWORD=x\n', 0o600);
  copyReal('infra/backup/backup.sh', repo, 'infra/backup/backup.sh');
  copyReal('infra/backup/restore-drill.sh', repo, 'infra/backup/restore-drill.sh');

  envPath = path.join(root, 'etc', 'bos.env');
  put(root, 'etc/bos.env', 'POSTGRES_PASSWORD=x\n', 0o600);

  fakeBin = path.join(root, 'bin');
  callDir = path.join(root, 'calls');
  put(
    fakeBin,
    'docker',
    [
      '#!/usr/bin/env bash',
      'if [ "$*" = "compose version --short" ]; then echo 2.24.4; exit 0; fi',
      'n=$(ls "$FAKE_DOCKER_CALLS" | wc -l)',
      'printf "%s\\0" "$@" > "$FAKE_DOCKER_CALLS/$n"',
      'for a in "$@"; do [[ $a == --services ]] && echo postgres; done',
      'exit 0',
      '',
    ].join('\n'),
    0o755,
  );
});

after(() => fs.rmSync(root, { recursive: true, force: true }));

// Runs a script with bash from an unrelated working directory. Returns the result and every recorded docker argv.
function run(script, args, env = {}) {
  fs.rmSync(callDir, { recursive: true, force: true });
  fs.mkdirSync(callDir);
  const r = spawnSync('bash', [script, ...args], {
    cwd: os.tmpdir(),
    encoding: 'utf8',
    env: {
      PATH: `${fakeBin}:${process.env.PATH}`,
      HOME: process.env.HOME ?? root,
      FAKE_DOCKER_CALLS: callDir,
      ...env,
    },
  });
  const calls = fs
    .readdirSync(callDir)
    .sort((a, b) => Number(a) - Number(b))
    .map((f) => fs.readFileSync(path.join(callDir, f), 'utf8').split('\0').slice(0, -1));
  return { ...r, calls };
}

const BUNDLE_PREFIX = () => [
  'compose',
  '--env-file',
  envPath,
  ...COMPOSE_FILES.flatMap((f) => ['-f', path.join(bundle, 'compose', f)]),
];

function assertBundleCalls(calls, profiles) {
  assert.ok(calls.length > 0, 'docker was called');
  for (const argv of calls) {
    assert.deepEqual(argv.slice(0, 11), BUNDLE_PREFIX(), argv.join(' '));
    assert.ok(!argv.some((a) => a.includes('compose.dev.yaml')), argv.join(' '));
    assert.ok(!argv.slice(0, 11).some((a) => a.startsWith('infra/')), argv.join(' '));
    for (const p of profiles) {
      const i = argv.indexOf(p);
      assert.ok(i > 0 && argv[i - 1] === '--profile', `${argv.join(' ')} has --profile ${p}`);
    }
  }
}

test('bundle: backup.sh runs compose through scripts/bos-dc.sh with the external env file', () => {
  const r = run(path.join(bundle, 'backup', 'backup.sh'), ['full'], { BOS_ENV_FILE: envPath });
  assert.equal(r.status, 0, r.stderr);
  assertBundleCalls(r.calls, ['core']);
  assert.ok(r.calls.some((a) => a.includes('--type=full') && a.includes('backup')));
});

test('bundle: backup.sh refuses without BOS_ENV_FILE and never calls docker', () => {
  const r = run(path.join(bundle, 'backup', 'backup.sh'), ['full']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /BOS_ENV_FILE/);
  assert.doesNotMatch(r.stderr, /pnpm|\.env\.example/);
  assert.equal(r.calls.length, 0);
});

test("bundle: restore-drill.sh runs through scripts/bos-dc.sh and takes the bundle's backup", () => {
  const r = run(path.join(bundle, 'backup', 'restore-drill.sh'), [], { BOS_ENV_FILE: envPath });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim().split('\n').at(-1).startsWith('{"result":"pass"'), true, r.stdout);
  assertBundleCalls(r.calls, ['core']);
  // The incremental backup comes from backup/backup.sh in bundle mode (same env file and compose files).
  assert.ok(r.calls.some((a) => a.includes('--type=incr') && a.includes('backup')));
  assert.ok(r.calls.some((a) => a.includes('restore-drill')));
  for (const a of r.calls.filter((c) => c.includes('restore-drill')))
    assertBundleCalls([a], ['core', 'tools']);
});

test('repo: backup.sh still uses the root .env and compose.dev.yaml', () => {
  const r = run(path.join(repo, 'infra', 'backup', 'backup.sh'), ['full']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.calls.length > 0);
  for (const argv of r.calls)
    assert.deepEqual(argv.slice(0, 9), [
      'compose',
      '--env-file',
      '.env',
      '-f',
      'infra/compose/compose.yaml',
      '-f',
      'infra/compose/compose.dev.yaml',
      '--profile',
      'core',
    ]);
});

// The runtime dir holds the provisioner PAT and bootstrap-prod.state: a runbook that does not back it up cannot
// restore a working install, so the drill fails on it like it does on ZITADEL_MASTERKEY and .env.
test('restore-drill.sh fails a runbook whose "What to back up" section lacks BOS_RUNTIME_DIR', () => {
  const drill = path.join(repo, 'infra', 'backup', 'restore-drill.sh');
  const runbook = (items) => {
    const p = path.join(root, 'runbook.md');
    fs.writeFileSync(
      p,
      `# Restore\n\n## What to back up\n\n${items.map((i) => `- ${i}`).join('\n')}\n\n## Other\n\nBOS_RUNTIME_DIR\n`,
    );
    return p;
  };
  const bad = run(drill, [], { RESTORE_RUNBOOK: runbook(['ZITADEL_MASTERKEY', '.env']) });
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout.trim().split('\n').at(-1), '{"result":"fail","step":"runbook-check"}');
  assert.match(bad.stderr, /BOS_RUNTIME_DIR/);
  // No backup or restore work before the runbook check: the only docker call is publishing the failure to Valkey.
  assert.ok(bad.calls.every((a) => a.includes('exec') && a.includes('valkey')));

  const good = run(drill, [], {
    RESTORE_RUNBOOK: runbook([
      'ZITADEL_MASTERKEY',
      '.env',
      'BOS_RUNTIME_DIR (the runtime directory)',
    ]),
  });
  assert.equal(good.status, 0, good.stderr);
  assert.ok(good.stdout.trim().split('\n').at(-1).startsWith('{"result":"pass"'));
  assert.ok(good.calls.every((a) => a.includes('infra/compose/compose.dev.yaml')));
});

// files-backup.sh (restic, the uploaded files) ships in backup/ too. From the bundle it must read RESTIC_PASSWORD from
// BOS_ENV_FILE, single-quoted the way make-prod-env.sh writes it, and hand it to docker through the environment only.
test('bundle: files-backup.sh reads RESTIC_PASSWORD from BOS_ENV_FILE and keeps it off argv', () => {
  copyReal('infra/backup/files-backup.sh', bundle, 'backup/files-backup.sh');
  const sentinel = 'restic-sentinel-7f3a';
  const env = path.join(root, 'etc', 'files.env');
  put(root, 'etc/files.env', `RESTIC_PASSWORD='${sentinel}'\n`, 0o600);
  const seen = path.join(root, 'restic-env-seen');
  const bin = path.join(root, 'bin-files');
  put(
    bin,
    'docker',
    [
      '#!/usr/bin/env bash',
      `printf '%s\n' "\${RESTIC_PASSWORD:-}" >> '${seen}'`,
      `for a in "$@"; do [[ $a == *${sentinel}* ]] && echo ARGV >> '${seen}'; done`,
      'exit 0',
      '',
    ].join('\n'),
    0o755,
  );
  const r = run(path.join(bundle, 'backup', 'files-backup.sh'), ['check'], {
    BOS_ENV_FILE: env,
    PATH: `${bin}:${process.env.PATH}`,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /RESTIC_PASSWORD is not set/);
  const values = fs.readFileSync(seen, 'utf8').trim().split('\n');
  assert.ok(values.includes(sentinel), 'docker got RESTIC_PASSWORD from BOS_ENV_FILE, unquoted');
  assert.ok(!values.includes('ARGV'), 'the password is never on docker argv');
});

test('bundle: files restore mounts uploads writable and verifies the snapshot', () => {
  copyReal('infra/backup/files-backup.sh', bundle, 'backup/files-backup.sh');
  const r = run(path.join(bundle, 'backup', 'files-backup.sh'), ['restore'], {
    BOS_ENV_FILE: envPath,
    RESTIC_PASSWORD: 'synthetic',
  });
  assert.equal(r.status, 0, r.stderr);
  const call = r.calls.find((args) => args.includes('bos_files:/data:rw'));
  assert.ok(call, 'mount the destination writable');
  assert.equal(call.at(-1), 'latest');
  assert.match(call.at(-3), /restic restore "\$1:\/data" .*--verify/);
});

test('scheduler runs the files backup in the same slot after a failed DB backup', () => {
  const dir = path.join(root, 'scheduler');
  copyReal('infra/backup/backup-scheduler.sh', dir, 'scheduler.sh');
  put(dir, 'pg_isready', '#!/bin/sh\nexit 0\n', 0o755);
  put(dir, 'gosu', '#!/bin/sh\nshift\nexec "$@"\n', 0o755);
  put(dir, 'backup.sh', 'exit 1\n');
  put(dir, 'files-backup.sh', 'echo "files:$1"\n');
  put(dir, 'sleep', '#!/bin/sh\nkill -TERM "$PPID"\n', 0o755);
  const r = run(path.join(dir, 'scheduler.sh'), [], { PATH: dir + ':' + process.env.PATH });
  assert.match(r.stderr, /FAILED/);
  assert.match(r.stdout, /files:backup/);
});
