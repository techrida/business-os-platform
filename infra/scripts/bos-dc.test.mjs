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

function run(
  version,
  { status = 0, envText = '', args = ['--profile', 'core', 'ps'], profiles } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'bos-dc-'));
  try {
    const bin = join(dir, 'bin');
    const log = join(dir, 'docker.log');
    const versionLog = join(dir, 'version.log');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'docker'),
      `#!/usr/bin/env bash
if [ "$*" = 'compose version --short' ]; then
  echo queried >>'${versionLog}'
  printf '%s' "$FAKE_COMPOSE_VERSION"
  exit "$FAKE_COMPOSE_VERSION_STATUS"
fi
printf '%s | mode=%s profiles=%s\n' "$*" "\${DOCUMENTS_SCAN_MODE-unset}" "\${COMPOSE_PROFILES-unset}" >>'${log}'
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
    writeFileSync(envFile, 'ENTRY_HOST=bos.example.invalid\n' + envText, { mode: 0o600 });
    const r = spawnSync('bash', [copy, ...args], {
      cwd: dir,
      env: {
        HOME: process.env.HOME,
        ...(profiles === undefined ? {} : { COMPOSE_PROFILES: profiles }),
        PATH: `${bin}:${process.env.PATH}`,
        BOS_ENV_FILE: envFile,
        FAKE_COMPOSE_VERSION: version,
        FAKE_COMPOSE_VERSION_STATUS: String(status),
      },
      encoding: 'utf8',
    });
    return {
      ...r,
      calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
      versionQueried: existsSync(versionLog),
    };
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
    assert.match(r.calls[0], / --profile core ps \|/, v);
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

test('off strips both files profile argument forms and the inherited profiles, and exports off', () => {
  const r = run('2.40.3', {
    envText: 'BOS_CLAMAV=off\n',
    args: ['--profile', 'core', '--profile', 'files', '--profile=files', '--profile=app', 'up'],
    profiles: 'core,files,obs,files',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.length, 1);
  assert.match(r.calls[0], / --profile core --profile=app up \| mode=off profiles=core,obs$/);
});

test('unset or on retains all profiles and exports clamav, even with an explicit matching mode', () => {
  for (const envText of ['', 'BOS_CLAMAV=on\nDOCUMENTS_SCAN_MODE=clamav\n']) {
    const r = run('2.40.3', {
      envText,
      args: ['--profile', 'files', '--profile=files', 'ps'],
      profiles: 'core,files',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.calls.length, 1);
    assert.match(
      r.calls[0],
      / --profile files --profile=files ps \| mode=clamav profiles=core,files$/,
    );
  }
});

test('invalid BOS_CLAMAV and mismatched explicit scan modes refuse before compose runs', () => {
  for (const [envText, message] of [
    ['BOS_CLAMAV=bad\n', /BOS_CLAMAV/],
    ['BOS_CLAMAV=\n', /BOS_CLAMAV/],
    ['BOS_CLAMAV=off\nDOCUMENTS_SCAN_MODE=clamav\n', /DOCUMENTS_SCAN_MODE/],
    ['DOCUMENTS_SCAN_MODE=off\n', /DOCUMENTS_SCAN_MODE/],
    ['DOCUMENTS_SCAN_MODE=\n', /DOCUMENTS_SCAN_MODE/],
    ['BOS_CLAMAV=off\nDOCUMENTS_SCAN_MODE=""\n', /DOCUMENTS_SCAN_MODE/],
  ]) {
    const r = run('2.40.3', { envText });
    assert.equal(r.status, 2);
    assert.match(r.stderr, message);
    assert.deepEqual(r.calls, []);
    assert.equal(r.versionQueried, false);
  }
});

test('last quoted CRLF assignment wins; env-file profiles are filtered and explicit service targets survive', () => {
  const envText =
    'BOS_CLAMAV=on\r\nexport BOS_CLAMAV="off" # operator choice\r\n' +
    "DOCUMENTS_SCAN_MODE='off'\r\nCOMPOSE_PROFILES='files,core'\r\n";
  for (const args of [
    ['stop', 'clamav'],
    ['rm', '-f', 'clamav'],
  ]) {
    const r = run('2.40.3', { envText, args });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.calls.length, 1);
    assert.ok(r.calls[0].endsWith(` ${args.join(' ')} | mode=off profiles=core`));
  }
});

test('off refuses wildcard profiles that would otherwise enable files', () => {
  for (const options of [
    { args: ['--profile', '*', 'ps'] },
    { args: ['--profile=*', 'ps'] },
    { profiles: '*' },
  ]) {
    const r = run('2.40.3', { envText: 'BOS_CLAMAV=off\n', ...options });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /wildcard profiles/);
    assert.equal(r.versionQueried, false);
    assert.deepEqual(r.calls, []);
  }
});

test("a BOS_CLAMAV line inside another key's multi-line quoted value is data, not the switch", () => {
  const envText =
    'POSTAL_WEBHOOK_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n' +
    'BOS_CLAMAV=off\n' +
    "DOCUMENTS_SCAN_MODE='off'\n" +
    '-----END PUBLIC KEY-----"\n';
  const r = run('2.40.3', { envText, args: ['--profile', 'files', 'ps'] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.length, 1);
  assert.match(r.calls[0], /--profile files ps \| mode=clamav /);
});

test('an escaped double quote does not end a multi-line value, so a BOS_CLAMAV line after it is still data', () => {
  for (const opening of ['"-----BEGIN \\"KEY\\"', '"-----BEGIN \\"']) {
    const envText =
      `POSTAL_WEBHOOK_PUBLIC_KEY=${opening}\n` +
      'abc\\"def\n' +
      'BOS_CLAMAV=off\n' +
      '-----END PUBLIC KEY-----"\n';
    const r = run('2.40.3', { envText, args: ['--profile', 'files', 'ps'] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.calls.length, 1);
    assert.match(r.calls[0], /--profile files ps \| mode=clamav /);
  }
});

test('a multi-line value of BOS_CLAMAV itself is refused before compose runs', () => {
  const r = run('2.40.3', { envText: 'BOS_CLAMAV="off\non"\n' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /BOS_CLAMAV in the env file has a multi-line value/);
  assert.deepEqual(r.calls, []);
});

// The compose files of one logged call, by file name, in order.
const composeFilesOf = (call) =>
  [...call.matchAll(/ -f \S*\/compose\/(compose(?:\.[a-z]+)?\.yaml)/g)].map((m) => m[1]);

test('BOS_EDGE_MODE picks the third compose file; absent is edge', () => {
  const base = ['compose.yaml', 'compose.prod.yaml'];
  for (const [envText, third] of [
    ['', ['compose.edge.yaml']],
    ['BOS_EDGE_MODE=edge\n', ['compose.edge.yaml']],
    ["BOS_EDGE_MODE='proxy'\n", []],
    [
      'BOS_EDGE_MODE=edge\nexport BOS_EDGE_MODE="standalone" # fresh VPS\n',
      ['compose.standalone.yaml'],
    ],
  ]) {
    const r = run('2.40.3', { envText });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.calls.length, 1);
    assert.deepEqual(
      composeFilesOf(r.calls[0]),
      [...base, ...third, 'compose.release.yaml'],
      JSON.stringify(envText),
    );
  }
});

test('an unknown, empty or multi-line BOS_EDGE_MODE is refused before compose runs', () => {
  for (const [envText, message] of [
    ['BOS_EDGE_MODE=vps\n', /BOS_EDGE_MODE in the env file must be edge, proxy or standalone/],
    ['BOS_EDGE_MODE=\n', /BOS_EDGE_MODE in the env file must be edge, proxy or standalone/],
    [
      'BOS_EDGE_MODE=Standalone\n',
      /BOS_EDGE_MODE in the env file must be edge, proxy or standalone/,
    ],
    ['BOS_EDGE_MODE="proxy\nstandalone"\n', /BOS_EDGE_MODE in the env file has a multi-line value/],
    [
      'BOS_EDGE_MODE=proxy\nBIND_ADDR=\n',
      /BIND_ADDR must be one literal IPv4 address in proxy mode/,
    ],
    [
      'BOS_EDGE_MODE=proxy\nBIND_ADDR=::\n',
      /BIND_ADDR must be one literal IPv4 address in proxy mode/,
    ],
    [
      "BOS_EDGE_MODE=proxy\nBIND_ADDR='[::]'\n",
      /BIND_ADDR must be one literal IPv4 address in proxy mode/,
    ],
    ['BOS_EDGE_MODE=proxy\nBIND_ADDR=${HOST_BIND}\n', /BIND_ADDR must be one literal IPv4 address/],
    ['BOS_EDGE_MODE=proxy\nBIND_ADDR=127.0.0.256\n', /BIND_ADDR must be one literal IPv4 address/],
    ['BOS_EDGE_MODE=proxy\nBIND_ADDR=localhost\n', /BIND_ADDR must be one literal IPv4 address/],
  ]) {
    const r = run('2.40.3', { envText });
    assert.equal(r.status, 2, JSON.stringify(envText));
    assert.match(r.stderr, message);
    assert.deepEqual(r.calls, []);
    assert.equal(r.versionQueried, false);
  }
});
