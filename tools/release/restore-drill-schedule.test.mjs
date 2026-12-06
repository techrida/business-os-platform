// The weekly restore drill (X-G02): the scheduler's backup heartbeat, the timer installer, and the drill's flags,
// results folder and Valkey publishing.
// Real: infra/backup/backup-scheduler.sh, restore-drill.sh, install-drill-timer.sh, backup.sh, files-backup.sh and
// scripts/bos-dc.sh, run in a bundle-shaped temp dir. Faked: docker, redis-cli, systemctl, pg_isready, gosu, sleep.
// Run with: node --test tools/release/restore-drill-schedule.test.mjs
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
let toolDir;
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
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bos-restore-drill-schedule-')));
  bundle = path.join(root, 'bos-release-v9.9.9');
  for (const f of COMPOSE_FILES) put(bundle, `compose/${f}`, 'services: {}\n');
  copyReal('infra/scripts/bos-dc.sh', bundle, 'scripts/bos-dc.sh');
  for (const s of ['backup.sh', 'restore-drill.sh', 'files-backup.sh', 'install-drill-timer.sh'])
    copyReal(`infra/backup/${s}`, bundle, `backup/${s}`);

  envPath = path.join(root, 'etc', 'bos.env');
  put(root, 'etc/bos.env', "POSTGRES_PASSWORD=x\nRESTIC_PASSWORD='synthetic'\n", 0o600);

  fakeBin = path.join(root, 'bin');
  callDir = path.join(root, 'calls');
  toolDir = path.join(root, 'tools');
  put(
    fakeBin,
    'docker',
    [
      '#!/usr/bin/env bash',
      'if [ "$*" = "compose version --short" ]; then echo 2.24.4; exit 0; fi',
      'n=$(ls "$FAKE_DOCKER_CALLS" | grep -c "^[0-9]*$")',
      'printf "%s\\0" "$@" > "$FAKE_DOCKER_CALLS/$n"',
      'has_exec=""; has_valkey=""; has_drill=""; inner=""; files=""',
      'for a in "$@"; do',
      '  [[ $a == exec ]] && has_exec=1',
      '  [[ $a == valkey ]] && has_valkey=1',
      '  [[ $a == restore-drill ]] && has_drill=1',
      '  [[ $a == *"pgbackrest --stanza=bos"* ]] && inner=1',
      '  [[ $a == *"restic --no-lock"* ]] && files=1',
      '  [[ $a == --services && ${FAKE_NO_POSTGRES:-} != 1 ]] && echo postgres',
      '  [[ $a == *clock_timestamp* ]] && echo "${FAKE_NOW:-2026-12-07 04:00:01.000000+00}"',
      'done',
      'if [[ -n $has_exec && -n $has_valkey ]]; then cat > "$FAKE_DOCKER_CALLS/stdin-$n"; echo OK; exit 0; fi',
      'if [[ -n $inner && -n $has_drill ]]; then',
      '  [[ -n ${FAKE_INNER_OUT:-} ]] && cat "$FAKE_INNER_OUT"',
      '  exit "${FAKE_INNER_EXIT:-0}"',
      'fi',
      'if [[ -n $files && -n ${FAKE_FILES_OUT:-} ]]; then cat "$FAKE_FILES_OUT"; fi',
      'exit 0',
      '',
    ].join('\n'),
    0o755,
  );
  put(fakeBin, 'sleep', '#!/bin/sh\nexit 0\n', 0o755);
});

after(() => fs.rmSync(root, { recursive: true, force: true }));

// Fresh fake redis-cli and systemctl: each call writes its argv (NUL-separated) to one file; redis-cli also writes
// whether REDISCLI_AUTH was set, and its value.
function writeTools() {
  fs.rmSync(toolDir, { recursive: true, force: true });
  for (const name of ['redis-cli', 'systemctl']) {
    put(
      toolDir,
      `bin/${name}`,
      [
        '#!/usr/bin/env bash',
        `d="${toolDir}/${name}-calls"; mkdir -p "$d"`,
        'n=$(ls "$d" | grep -c "^[0-9]*$")',
        'printf "%s\\0" "$@" > "$d/$n"',
        name === 'redis-cli'
          ? 'printf "%s|%s" "${REDISCLI_AUTH+set}" "${REDISCLI_AUTH:-}" > "$d/auth-$n"; echo "${FAKE_REDIS_REPLY:-OK}"'
          : 'exit 0',
        '',
      ].join('\n'),
      0o755,
    );
  }
}

function toolCalls(name) {
  const d = path.join(toolDir, `${name}-calls`);
  if (!fs.existsSync(d)) return [];
  return fs
    .readdirSync(d)
    .filter((f) => /^\d+$/.test(f))
    .sort((a, b) => Number(a) - Number(b))
    .map((f) => ({
      argv: fs.readFileSync(path.join(d, f), 'utf8').split('\0').slice(0, -1),
      auth: name === 'redis-cli' ? fs.readFileSync(path.join(d, `auth-${f}`), 'utf8') : null,
    }));
}

// Runs a script with bash from an unrelated working directory. Returns the result, every recorded docker argv, and
// the stdin of each docker call that had one recorded (by call index).
function run(script, args, env = {}) {
  fs.rmSync(callDir, { recursive: true, force: true });
  fs.mkdirSync(callDir);
  writeTools();
  const r = spawnSync('bash', [script, ...args], {
    cwd: os.tmpdir(),
    encoding: 'utf8',
    env: {
      PATH: `${path.join(toolDir, 'bin')}:${fakeBin}:${process.env.PATH}`,
      HOME: process.env.HOME ?? root,
      FAKE_DOCKER_CALLS: callDir,
      ...env,
    },
  });
  const names = fs.readdirSync(callDir);
  const calls = names
    .filter((f) => /^\d+$/.test(f))
    .sort((a, b) => Number(a) - Number(b))
    .map((f) => fs.readFileSync(path.join(callDir, f), 'utf8').split('\0').slice(0, -1));
  const stdin = {};
  for (const f of names.filter((n) => n.startsWith('stdin-')))
    stdin[Number(f.slice(6))] = fs.readFileSync(path.join(callDir, f), 'utf8');
  return { ...r, calls, stdin };
}

const lastLine = (s) => s.trim().split('\n').at(-1);

// ---- the scheduler's backup heartbeat (K1-K3) ------------------------------------------------------------------

function scheduler(backupExit) {
  const dir = path.join(root, `scheduler-${backupExit}`);
  copyReal('infra/backup/backup-scheduler.sh', dir, 'scheduler.sh');
  put(dir, 'pg_isready', '#!/bin/sh\nexit 0\n', 0o755);
  put(dir, 'gosu', '#!/bin/sh\nshift\nexec "$@"\n', 0o755);
  put(dir, 'backup.sh', `exit ${backupExit}\n`);
  put(dir, 'files-backup.sh', 'echo "files:$1"\n');
  put(dir, 'sleep', '#!/bin/sh\nkill -TERM "$PPID"\n', 0o755);
  put(dir, 'valkey_password', 'pw-sentinel');
  return dir;
}

function runScheduler(dir, env = {}) {
  return run(path.join(dir, 'scheduler.sh'), [], {
    PATH: `${path.join(toolDir, 'bin')}:${dir}:${process.env.PATH}`,
    VALKEY_PASSWORD_FILE: path.join(dir, 'valkey_password'),
    ...env,
  });
}

test('the scheduler records each successful backup in Valkey, with the password kept off argv', () => {
  const r = runScheduler(scheduler(0));
  const calls = toolCalls('redis-cli');
  assert.equal(calls.length, 2, r.stderr);
  for (const [i, kind] of ['database', 'files'].entries()) {
    const [h, host, set, key, value, ...rest] = calls[i].argv;
    assert.deepEqual(
      [h, host, set, key, rest],
      ['-h', 'valkey', 'SET', `bos:ops:backup-last-success:${kind}`, []],
    );
    assert.match(value, /^\d+$/);
    assert.equal(calls[i].auth, 'set|pw-sentinel');
    assert.ok(!calls[i].argv.some((a) => a.includes('pw-sentinel')));
  }
  assert.match(r.stderr, /recorded the database backup time/);
});

test('a failed database backup records nothing for the database', () => {
  const r = runScheduler(scheduler(1));
  const calls = toolCalls('redis-cli');
  assert.equal(calls.length, 1, r.stderr);
  assert.equal(calls[0].argv[3], 'bos:ops:backup-last-success:files');
  assert.match(r.stderr, /FAILED/);
});

test('a Valkey failure is a warning and the files backup still runs', () => {
  const r = runScheduler(scheduler(0), { FAKE_REDIS_REPLY: '(error) NOAUTH' });
  assert.match(r.stderr, /WARNING: could not record the database backup time/);
  assert.match(r.stdout, /files:backup/);
  assert.doesNotMatch(r.stderr, /NOAUTH/);
});

// ---- the timer installer (I1-I3) -------------------------------------------------------------------------------

const installer = () => path.join(bundle, 'backup', 'install-drill-timer.sh');

test("the installer writes a weekly service and timer that run the bundle's drill with --pitr", () => {
  const u = path.join(root, 'u');
  const res = path.join(root, 'r');
  const r = run(installer(), [
    '--unit-dir',
    u,
    '--results-dir',
    res,
    '--env-file',
    envPath,
    '--no-enable',
  ]);
  assert.equal(r.status, 0, r.stderr);
  const service = fs.readFileSync(path.join(u, 'bos-restore-drill.service'), 'utf8');
  assert.match(service, /^Type=oneshot$/m);
  assert.ok(service.includes(`Environment=BOS_ENV_FILE=${envPath}\n`), service);
  assert.ok(
    service.includes(
      `ExecStart=/bin/bash "${bundle}/backup/restore-drill.sh" --pitr --results-dir "${res}"\n`,
    ),
    service,
  );
  const timer = fs.readFileSync(path.join(u, 'bos-restore-drill.timer'), 'utf8');
  assert.match(timer, /^OnCalendar=Mon \*-\*-\* 04:00:00 UTC$/m);
  assert.match(timer, /^Persistent=true$/m);
  assert.match(timer, /^WantedBy=timers\.target$/m);
  assert.ok(fs.statSync(res).isDirectory());
  assert.equal(toolCalls('systemctl').length, 0);
});

test('the installer refuses a missing env file in a bundle', () => {
  const u = path.join(root, 'u2');
  const missing = path.join(root, 'none');
  const r = run(installer(), ['--env-file', missing, '--unit-dir', u, '--no-enable']);
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.stderr.includes(missing), r.stderr);
  assert.ok(!fs.existsSync(path.join(u, 'bos-restore-drill.service')));
  assert.ok(!fs.existsSync(path.join(u, 'bos-restore-drill.timer')));
});

test('the installer enables the timer', () => {
  const u = path.join(root, 'u3');
  const r = run(installer(), [
    '--unit-dir',
    u,
    '--results-dir',
    path.join(root, 'r3'),
    '--env-file',
    envPath,
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    toolCalls('systemctl').map((c) => c.argv),
    [['daemon-reload'], ['enable', '--now', 'bos-restore-drill.timer']],
  );
});

// ---- the drill's result: unchanged line, results folder, publishing (D1-D3, D8) ----------------------------------

const drill = () => path.join(bundle, 'backup', 'restore-drill.sh');
const runDrill = (args, env = {}) => run(drill(), args, { BOS_ENV_FILE: envPath, ...env });
const PUBLISH = 'valkey-cli -x SET bos:ops:restore-drill:last';

// The published value: stdin of the docker call that runs valkey-cli -x SET in the valkey container.
function published(r) {
  const i = r.calls.findIndex(
    (a) =>
      a.includes('exec') &&
      a.includes('-T') &&
      a.includes('valkey') &&
      a.some((x) => x.includes(PUBLISH)),
  );
  assert.ok(i >= 0, 'the result was published to Valkey');
  return r.stdin[i];
}

test('without flags the result line is unchanged and is published with its time', () => {
  const r = runDrill([]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(lastLine(r.stdout), /^\{"result":"pass","rto_seconds":\d+\}$/);
  assert.match(published(r), /^\{"result":"pass","rto_seconds":\d+,"at":\d+\}$/);
});

test('--results-dir keeps one file per run and only the newest 12', () => {
  const res = path.join(root, 'res');
  fs.mkdirSync(res, { recursive: true });
  for (let i = 1; i <= 13; i += 1)
    put(res, `restore-drill-20250101T0000${String(i).padStart(2, '0')}Z.json`, '{}\n');
  const r = runDrill(['--results-dir', res]);
  assert.equal(r.status, 0, r.stderr);
  const files = fs
    .readdirSync(res)
    .filter((f) => /^restore-drill-.*\.json$/.test(f))
    .sort();
  assert.equal(files.length, 12);
  assert.ok(!files.includes('restore-drill-20250101T000001Z.json'));
  assert.ok(!files.includes('restore-drill-20250101T000002Z.json'));
  const newest = fs.readFileSync(path.join(res, files.at(-1)), 'utf8');
  assert.match(newest, /"result":"pass"/);
  assert.match(newest, /"at":\d+/);
});

test('a failed drill reports, keeps and publishes the failure', () => {
  const res = path.join(root, 'res3');
  const r = runDrill(['--results-dir', res], { FAKE_NO_POSTGRES: '1' });
  assert.notEqual(r.status, 0);
  assert.equal(lastLine(r.stdout), '{"result":"fail","step":"postgres-running"}');
  const kept = fs.readdirSync(res).filter((f) => /^restore-drill-.*\.json$/.test(f));
  assert.equal(kept.length, 1);
  for (const text of [fs.readFileSync(path.join(res, kept[0]), 'utf8'), published(r)]) {
    assert.match(text, /"result":"fail"/);
    assert.match(text, /"step":"postgres-running"/);
    assert.match(text, /"at":\d+/);
  }
});

test('an unknown flag or a relative results folder is refused before docker runs', () => {
  for (const args of [['--nope'], ['--results-dir', 'rel']]) {
    const r = runDrill(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.doesNotMatch(r.stdout, /\{"result"/);
    assert.equal(r.calls.length, 0);
  }
});

// ---- --pitr (D4) -----------------------------------------------------------------------------------------------

// The docker call that runs the INNER restore script in the restore-drill service.
const innerCall = (r) =>
  r.calls.find(
    (a) => a.includes('restore-drill') && a.some((x) => x.includes('pgbackrest --stanza=bos')),
  );

test('--pitr writes two more rows around a target time and restores to that time', () => {
  const r = runDrill(['--pitr']);
  assert.equal(r.status, 0, r.stderr);
  const inserts = r.calls.filter((a) =>
    a.some((x) => x.includes('INSERT INTO ops.restore_canary')),
  );
  assert.equal(inserts.length, 3);
  const inner = innerCall(r);
  assert.ok(inner, 'the drill ran INNER');
  assert.ok(inner.includes('PITR_TARGET=2026-12-07 04:00:01.000000+00'), inner.join(' '));
  assert.ok(inner.at(-1).includes('--type=time'));
  assert.match(lastLine(r.stdout), /^\{"result":"pass","rto_seconds":\d+,"pitr":true\}$/);
});

// ---- --two-tenant (D5-D7, D9) ----------------------------------------------------------------------------------

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const V1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const V2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function fakeOut(name, lines) {
  const p = path.join(root, name);
  fs.writeFileSync(p, `${lines.join('\n')}\n`);
  return p;
}

const SUMMARY = ['tenants 2', 'tables 3', 'narrowed 0', 'skipped 0'];

test('--two-tenant snapshots files first and reports the two tenants', () => {
  const r = runDrill(['--two-tenant'], {
    FAKE_INNER_OUT: fakeOut('inner-d5', [
      ...SUMMARY,
      `docrow ${T1} ${T1}/${V1} aa11`,
      `docrow ${T2} ${T2}/${V2} bb22`,
    ]),
    FAKE_FILES_OUT: fakeOut('files-d5', [`file aa11 ${T1}/${V1}`, `file bb22 ${T2}/${V2}`]),
  });
  assert.equal(r.status, 0, r.stderr);
  const snapshot = r.calls.findIndex((a) => a.join(' ').includes('backup /data/clean'));
  const incr = r.calls.findIndex((a) => a.includes('--type=incr'));
  assert.ok(snapshot >= 0 && incr > snapshot, `files snapshot ${snapshot} before incr ${incr}`);
  assert.ok(innerCall(r).includes('TWO_TENANT=1'));
  const files = r.calls.find(
    (a) => a.includes('restore-drill') && a.some((x) => x.includes('restic --no-lock')),
  );
  assert.ok(files, 'the drill restored the files repository');
  const u = files.indexOf('-u');
  assert.ok(u > 0 && files[u + 1] === 'root', files.join(' '));
  assert.ok(
    lastLine(r.stdout).endsWith(
      ',"twoTenant":{"tenants":2,"tables":3,"files":2,"orphans":0,"missing":0,"narrowed":0},"singleTenantRestore":"not supported (X-T11 not built)"}',
    ),
    r.stdout,
  );
});

test("a restored file in the wrong tenant's folder fails the drill", () => {
  const r = runDrill(['--two-tenant'], {
    FAKE_INNER_OUT: fakeOut('inner-d6', [...SUMMARY, `docrow ${T1} ${T2}/${V1} aa11`]),
    FAKE_FILES_OUT: fakeOut('files-d6', [`file aa11 ${T2}/${V1}`]),
  });
  assert.notEqual(r.status, 0);
  assert.equal(lastLine(r.stdout), '{"result":"fail","step":"two-tenant-files"}');
});

test("a tenant that can see another tenant's rows fails the drill", () => {
  const r = runDrill(['--two-tenant'], {
    FAKE_INNER_OUT: fakeOut('inner-d7', ['failed two-tenant-isolation']),
    FAKE_INNER_EXIT: '1',
  });
  assert.notEqual(r.status, 0);
  assert.equal(lastLine(r.stdout), '{"result":"fail","step":"two-tenant-isolation"}');
});

test('--two-tenant with no table under the tenant rule fails', () => {
  const r = runDrill(['--two-tenant'], {
    FAKE_INNER_OUT: fakeOut('inner-d9', ['failed two-tenant-data']),
    FAKE_INNER_EXIT: '1',
  });
  assert.notEqual(r.status, 0);
  assert.equal(lastLine(r.stdout), '{"result":"fail","step":"two-tenant-data"}');
});

// ---- fixes from review -----------------------------------------------------------------------------------------

test('pruning old results keeps file names whole when the folder has a space', () => {
  const res = path.join(root, 'kept results');
  const decoy = path.join(root, 'kept');
  put(root, 'kept', 'not a result\n');
  for (let i = 1; i <= 13; i += 1)
    put(res, `restore-drill-20250101T0000${String(i).padStart(2, '0')}Z.json`, '{}\n');
  const r = runDrill(['--results-dir', res]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readdirSync(res).filter((f) => f.startsWith('restore-drill-')).length, 12);
  assert.ok(fs.existsSync(decoy), 'a path outside the results folder is never deleted');
});

test('the files restore runs with the capabilities restic needs to put back owners and modes', () => {
  const r = runDrill(['--two-tenant'], {
    FAKE_INNER_OUT: fakeOut('inner-caps', [...SUMMARY, `docrow ${T1} ${T1}/${V1} aa11`]),
    FAKE_FILES_OUT: fakeOut('files-caps', [`file aa11 ${T1}/${V1}`]),
  });
  assert.equal(r.status, 0, r.stderr);
  const files = r.calls.find(
    (a) => a.includes('restore-drill') && a.some((x) => x.includes('restic --no-lock')),
  );
  const caps = files.flatMap((a, i) => (a === '--cap-add' ? [files[i + 1]] : []));
  assert.deepEqual(caps, ['CHOWN', 'DAC_OVERRIDE', 'FOWNER']);
});

test('pruning keeps the newest results even when the shell sorts globs in reverse', () => {
  const res = path.join(root, 'kept reversed');
  for (let i = 1; i <= 13; i += 1)
    put(res, `restore-drill-20250101T0000${String(i).padStart(2, '0')}Z.json`, '{}\n');
  put(root, 'reverse-globs.sh', 'GLOBSORT=-name\n');
  const r = runDrill(['--results-dir', res], { BASH_ENV: path.join(root, 'reverse-globs.sh') });
  assert.equal(r.status, 0, r.stderr);
  const left = fs.readdirSync(res).sort();
  assert.equal(left.length, 12);
  assert.ok(!left.includes('restore-drill-20250101T000001Z.json'), left.join(' '));
  assert.ok(!left.includes('restore-drill-20250101T000002Z.json'), left.join(' '));
});
