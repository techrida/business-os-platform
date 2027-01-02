// Policy test (X-G08): the Valkey users valkey-start.sh writes, and what each may touch on a real Valkey.
// Run: node --test tools/policy/valkey-acl.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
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
  `user bos-api on resetpass >${v.valkey_api_password} resetkeys ~bull:* ~bos:* ~t:* ~dl:* resetchannels &bull:* &bos:* nocommands +@all -@dangerous +info -script|flush -script|kill -script|debug -function -scan -randomkey -dbsize -client|tracking -pubsub (+exists +ttl ~ws:sess:* ~pt:sess:*)`,
  `user bos-worker on resetpass >${v.valkey_worker_password} resetkeys ~bull:* ~bos:* ~t:* ~dl:* resetchannels &bull:* &bos:* nocommands +@all -@dangerous +info -script|flush -script|kill -script|debug -function -scan -randomkey -dbsize -client|tracking -pubsub`,
  `user bos-workspace on resetpass >${v.valkey_workspace_password} resetkeys ~ws:* ~bos:sessions:* ~bos:sess-revoked:* %R~bos:sign-out:* %R~bos:valkey-instance %R~bos:diag:policy:* resetchannels nocommands +@all -@dangerous +info -script|flush -script|kill -script|debug -function -scan -randomkey -dbsize -client|tracking -pubsub`,
  `user bos-portal on resetpass >${v.valkey_portal_password} resetkeys ~pt:* ~bos:sessions:* ~bos:sess-revoked:* %R~bos:sign-out:* %R~bos:valkey-instance %R~bos:diag:policy:* resetchannels nocommands +@all -@dangerous +info -script|flush -script|kill -script|debug -function -scan -randomkey -dbsize -client|tracking -pubsub`,
];
const OIDC_LINES = [
  `requirepass ${v.valkey_password}`,
  `user bos-workspace on resetpass >${v.valkey_workspace_password} resetkeys ~ws:* resetchannels nocommands +@all -@dangerous +info -script|flush -script|kill -script|debug -function -scan -randomkey -dbsize -client|tracking -pubsub`,
  `user bos-portal on resetpass >${v.valkey_portal_password} resetkeys ~pt:* resetchannels nocommands +@all -@dangerous +info -script|flush -script|kill -script|debug -function -scan -randomkey -dbsize -client|tracking -pubsub`,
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

// ---------------------------------------------------------------- A: a real Valkey (skipped without Docker)
const hasDocker = spawnSync('docker', ['version'], { encoding: 'utf8' }).status === 0;
const repo = fileURLToPath(new URL('../../', import.meta.url));
const valkeyImage = /^\s*image:\s*(valkey\/valkey:\S+@sha256:[0-9a-f]{64})\s*$/m.exec(
  readFileSync(join(repo, 'infra/compose/compose.yaml'), 'utf8'),
)?.[1];

const PASSWORD_OF = {
  default: VALUES.valkey_password,
  'bos-api': VALUES.valkey_api_password,
  'bos-worker': VALUES.valkey_worker_password,
  'bos-workspace': VALUES.valkey_workspace_password,
  'bos-portal': VALUES.valkey_portal_password,
};
const APP_USERS = ['bos-api', 'bos-worker', 'bos-workspace', 'bos-portal'];

/** valkey-cli in the container, the password through REDISCLI_AUTH (never on argv). Returns stdout + stderr. */
function cli(name, { user = 'default', password = PASSWORD_OF[user] } = {}, ...args) {
  const userArgs = user === 'default' ? [] : ['--user', user];
  const r = spawnSync(
    'docker',
    ['exec', '-e', `REDISCLI_AUTH=${password}`, name, 'valkey-cli', ...userArgs, ...args],
    { encoding: 'utf8' },
  );
  return `${r.stdout}${r.stderr}`.trim();
}

/** ACL DRYRUN as the default user: what <user> may do, without doing it. */
const dry = (name, user, ...command) => cli(name, {}, 'ACL', 'DRYRUN', user, ...command);

function startValkey(role, dir, { suffix = role, flags = [], serverFlags = [] } = {}) {
  const name = `bos-acl-test-${suffix}-${process.pid}`;
  const r = spawnSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--name',
      name,
      '--network',
      'none',
      ...flags,
      '-v',
      `${dir}:/run/secrets:ro`,
      '-v',
      `${join(repo, 'infra/valkey/valkey-start.sh')}:/opt/bos/valkey-start.sh:ro`,
      valkeyImage,
      'sh',
      '/opt/bos/valkey-start.sh',
      role,
      ...serverFlags,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, `docker run ${role}: ${r.stderr}`);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (cli(name, {}, 'ping') === 'PONG') return name;
    spawnSync('sleep', ['0.25']);
  }
  const logs = spawnSync('docker', ['logs', name], { encoding: 'utf8' });
  spawnSync('docker', ['rm', '-f', name]);
  assert.fail(`valkey ${role} did not answer PONG in 30 s:\n${logs.stdout}${logs.stderr}`);
}

describe(
  'a real Valkey started by the script',
  { skip: !hasDocker && 'docker is not available' },
  () => {
    let dir;
    let main;
    let oidc;

    before(() => {
      assert.ok(valkeyImage, 'the pinned valkey image in infra/compose/compose.yaml');
      dir = secretsDir();
      main = startValkey('main', dir);
      oidc = startValkey('oidc', dir);
    });

    after(() => {
      for (const name of [main, oidc]) if (name) spawnSync('docker', ['rm', '-f', name]);
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    test('A1 api and worker may use the queue and their own keys', () => {
      assert.equal(dry(main, 'bos-api', 'SET', 'bull:q:1', 'v'), 'OK');
      assert.equal(dry(main, 'bos-worker', 'HSET', 'bull:q:1', 'f', 'v'), 'OK');
      assert.equal(dry(main, 'bos-api', 'SET', 'dl:x', '1', 'NX', 'EX', '120'), 'OK');
      assert.equal(
        dry(main, 'bos-api', 'SET', 't:00000000-0000-0000-0000-000000000001:alert:x', '1'),
        'OK',
      );
      assert.equal(dry(main, 'bos-api', 'SET', 'bos:sign-out:u', 'v'), 'OK');
    });

    test('A2 the web apps cannot touch the queue and only read the sign-out marks', () => {
      assert.match(dry(main, 'bos-workspace', 'SET', 'bull:q:1', 'v'), /no permissions/i);
      assert.match(dry(main, 'bos-portal', 'GET', 'bull:q:1'), /no permissions/i);
      assert.equal(dry(main, 'bos-workspace', 'GET', 'bos:sign-out:u'), 'OK');
      assert.match(dry(main, 'bos-workspace', 'SET', 'bos:sign-out:u', 'v'), /no permissions/i);
      assert.equal(dry(main, 'bos-workspace', 'GET', 'bos:valkey-instance'), 'OK');
      assert.equal(dry(main, 'bos-workspace', 'SADD', 'bos:sessions:u', 'x'), 'OK');
      assert.equal(dry(main, 'bos-workspace', 'SET', 'ws:sess:a', 'v'), 'OK');
    });

    test('A3 each web app sees only its own prefix', () => {
      assert.equal(dry(main, 'bos-portal', 'SET', 'pt:sess:a', 'v'), 'OK');
      assert.match(dry(main, 'bos-portal', 'GET', 'ws:sess:a'), /no permissions/i);
      assert.match(dry(main, 'bos-workspace', 'GET', 'pt:sess:a'), /no permissions/i);
      assert.match(dry(main, 'bos-api', 'GET', 'ws:sess:a'), /no permissions/i);
      assert.match(dry(main, 'bos-api', 'SET', 'ws:sess:a', 'v'), /no permissions/i);
      assert.match(dry(main, 'bos-api', 'DEL', 'ws:sess:a'), /no permissions/i);
      assert.match(dry(main, 'bos-api', 'GET', 'pt:sess:a'), /no permissions/i);
      assert.equal(dry(main, 'bos-api', 'EXISTS', 'ws:sess:a'), 'OK');
      assert.equal(dry(main, 'bos-api', 'TTL', 'ws:sess:a'), 'OK');
      assert.equal(dry(main, 'bos-api', 'EXISTS', 'pt:sess:a'), 'OK');
      assert.equal(dry(main, 'bos-api', 'TTL', 'pt:sess:a'), 'OK');
    });

    test('A4 no app user may run admin commands on either server, every app user may run INFO', () => {
      const pairs = [
        ...APP_USERS.map((user) => [main, user]),
        [oidc, 'bos-workspace'],
        [oidc, 'bos-portal'],
      ];
      for (const [server, user] of pairs) {
        assert.equal(dry(server, user, 'INFO'), 'OK', `${user} INFO`);
        assert.match(dry(server, user, 'KEYS', '*'), /no permissions/i, `${user} KEYS`);
        assert.match(dry(server, user, 'FLUSHALL'), /no permissions/i, `${user} FLUSHALL`);
        assert.match(
          dry(server, user, 'CONFIG', 'GET', 'maxmemory'),
          /no permissions/i,
          `${user} CONFIG`,
        );
        // Keyless commands that reach every app's state: the key patterns cannot stop them.
        for (const command of [
          ['SCRIPT', 'FLUSH'],
          ['SCRIPT', 'KILL'],
          ['FUNCTION', 'FLUSH'],
          ['FUNCTION', 'DELETE', 'lib'],
          // A synchronous script debug session blocks the whole server.
          ['SCRIPT', 'DEBUG', 'SYNC'],
          // Key names and counts of every app: the key patterns do not filter these.
          ['SCAN', '0'],
          ['RANDOMKEY'],
          ['DBSIZE'],
          // Broadcast tracking sends the names of other apps' changed keys; PUBSUB lists every channel.
          ['CLIENT', 'TRACKING', 'ON', 'BCAST'],
          ['PUBSUB', 'CHANNELS'],
        ]) {
          assert.match(
            dry(server, user, ...command),
            /no permissions/i,
            `${user} ${command.join(' ')}`,
          );
        }
      }
    });

    test('A5 the login-state server knows only the two web app users', () => {
      assert.equal(dry(oidc, 'bos-workspace', 'SET', 'ws:oidc:s', 'v'), 'OK');
      assert.match(dry(oidc, 'bos-workspace', 'SET', 'pt:oidc:s', 'v'), /no permissions/i);
      assert.deepEqual(cli(oidc, {}, 'ACL', 'USERS').split('\n'), [
        'bos-portal',
        'bos-workspace',
        'default',
      ]);
    });

    test('A6 each user signs in with its own password only', () => {
      assert.equal(cli(main, { user: 'bos-api' }, 'PING'), 'PONG');
      const wrong = cli(main, { user: 'bos-api', password: VALUES.valkey_worker_password }, 'PING');
      assert.notEqual(wrong, 'PONG');
      assert.match(wrong, /WRONGPASS/);
      assert.equal(cli(main, {}, 'PING'), 'PONG');
    });
  },
);

/** The cap_add list of one compose.yaml service, as `docker run` flags. */
function composeCapFlags(service) {
  const text = readFileSync(join(repo, 'infra/compose/compose.yaml'), 'utf8');
  const start = text.indexOf(`\n  ${service}:\n`);
  const end = text.slice(start + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  const block = text.slice(start, start + 1 + end);
  const caps = /^\s*cap_add:\s*\[([^\]]*)\]/m
    .exec(block)?.[1]
    .split(',')
    .map((c) => c.trim());
  assert.ok(caps?.length, `cap_add of ${service}`);
  return [
    '--security-opt',
    'no-new-privileges:true',
    '--cap-drop',
    'ALL',
    ...caps.flatMap((c) => ['--cap-add', c]),
  ];
}

test(
  'A7 main Valkey starts again on its own append-only data with the compose capabilities',
  { skip: !hasDocker && 'docker is not available' },
  () => {
    // The image's entrypoint walks /data as root before it drops to valkey; appendonlydir is valkey's and 0700.
    const volume = `bos-acl-test-aof-${process.pid}`;
    const dir = secretsDir();
    // Compose secret files are readable by root without DAC_OVERRIDE; make the fixture match, so only the restart
    // walk over /data can need it.
    chmodSync(dir, 0o755);
    for (const file of readdirSync(dir)) chmodSync(join(dir, file), 0o644);
    const flags = [...composeCapFlags('valkey'), '-v', `${volume}:/data`];
    // As compose runs main Valkey (append-only), with every write synced so a stop keeps it.
    const serverFlags = ['--appendonly', 'yes', '--appendfsync', 'always'];
    let name;
    try {
      assert.equal(spawnSync('docker', ['volume', 'create', volume]).status, 0);
      name = startValkey('main', dir, { suffix: 'aof1', flags, serverFlags });
      assert.equal(cli(name, {}, 'SET', 'kept', 'yes'), 'OK');
      assert.equal(spawnSync('docker', ['stop', name]).status, 0, 'the first Valkey stops');
      name = startValkey('main', dir, { suffix: 'aof2', flags, serverFlags });
      assert.equal(cli(name, {}, 'GET', 'kept'), 'yes');
    } finally {
      if (name) spawnSync('docker', ['rm', '-f', name]);
      spawnSync('docker', ['volume', 'rm', '-f', volume]);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
