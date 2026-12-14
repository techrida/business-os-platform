// The real backup scripts run from an unpacked release bundle; docker is faked and records argv plus the
// RESTIC_REPOSITORY used by each call. Run with: node --test tools/release/backup-offsite.test.mjs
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
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bos-backup-offsite-')));
  bundle = path.join(root, 'bos-release-v9.9.9');
  for (const f of COMPOSE_FILES) put(bundle, `compose/${f}`, 'services: {}\n');
  copyReal('infra/scripts/bos-dc.sh', bundle, 'scripts/bos-dc.sh');
  copyReal('infra/backup/backup.sh', bundle, 'backup/backup.sh');
  copyReal('infra/backup/files-backup.sh', bundle, 'backup/files-backup.sh');
  copyReal('infra/backup/restore-drill.sh', bundle, 'backup/restore-drill.sh');

  envPath = path.join(root, 'etc', 'bos.env');
  put(root, 'etc/bos.env', "POSTGRES_PASSWORD=x\nRESTIC_PASSWORD='synthetic'\n", 0o600);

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
      'printf "RESTIC_REPOSITORY=%s\\0" "${RESTIC_REPOSITORY:-}" >> "$FAKE_DOCKER_CALLS/$n"',
      'for a in "$@"; do [[ $a == --services ]] && echo postgres; done',
      'if [ "${FAKE_DOCKER_EXIT:-}" = 4 ]; then',
      '  for a in "$@"; do',
      '    [[ $a == *"/var/lib/pgbackrest-repo2/backup/bos/backup.info"* ]] && exit 4',
      '  done',
      'fi',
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

test("pgbackrest.conf has an encrypted posix repo2 with repo1's retention, and the image creates its folder", () => {
  const config = fs.readFileSync(path.join(REPO, 'infra/postgres/pgbackrest.conf'), 'utf8');
  for (const line of [
    'repo2-path=/var/lib/pgbackrest-repo2',
    'repo2-type=posix',
    'repo2-cipher-type=aes-256-cbc',
    'repo2-retention-full-type=count',
    'repo2-retention-full=2',
  ])
    assert.ok(config.split(/\r?\n/).includes(line), `missing config line: ${line}`);
  assert.equal(
    config.split(/\r?\n/).some((line) => line.startsWith('repo2-s3')),
    false,
    'repo2 is not configured for S3',
  );

  const dockerfile = fs.readFileSync(path.join(REPO, 'infra/postgres/Dockerfile'), 'utf8');
  assert.match(dockerfile, /install -d -o postgres -g postgres -m 0750 [^\n]*\/var\/lib\/pgbackrest-repo2/);
});

test('backup.sh takes each backup in repo1, then in repo2, with the same type', () => {
  const r = run(path.join(bundle, 'backup', 'backup.sh'), ['incr'], { BOS_ENV_FILE: envPath });
  assert.equal(r.status, 0, r.stderr);

  const backupCalls = r.calls
    .map((args, index) => ({ args, index }))
    .filter(({ args }) => args.includes('backup') && args.includes('--type=incr'));
  assert.equal(backupCalls.length, 2, 'one incremental backup per repository');
  assert.ok(backupCalls[0].args.includes('--repo=1'), 'the first backup uses repo1');
  assert.ok(backupCalls[1].args.includes('--repo=2'), 'the later backup uses repo2');
  const stanzaIndex = r.calls.findIndex((args) => args.includes('stanza-create'));
  assert.ok(stanzaIndex >= 0, 'the stanza is created');
  assert.ok(stanzaIndex < backupCalls[0].index, 'stanza-create comes before both backups');
});

test('backup.sh refuses a plain repo2 and says how to start it again', () => {
  const r = run(path.join(bundle, 'backup', 'backup.sh'), ['incr'], {
    BOS_ENV_FILE: envPath,
    FAKE_DOCKER_EXIT: '4',
  });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /repo2[^\n]*UNENCRYPTED/);
  assert.ok(r.stderr.includes('bos_pgbackrest-repo2'));
  assert.equal(
    r.calls.some((args) => args.includes('--type=incr')),
    false,
    'no backup starts after the encryption check fails',
  );
});
