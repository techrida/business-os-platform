// Policy test (X-G01): the upgrade drill never reaches the live stack and says what it checked.
// Run: node --test tools/policy/upgrade-drill.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const script = read('infra/backup/upgrade-drill.sh');
const compose = read('infra/backup/upgrade-drill.compose.yaml');

/** The script's lines with `\` continuations joined, so one command is one line. */
const commands = script.replace(/\\\n\s*/g, ' ').split('\n');

test('documents its arguments, modes and exit codes', () => {
  assert.ok(
    script.includes(
      'bash infra/backup/upgrade-drill.sh --wave <n> --out <dir> [--from <tag>] [--mode full|both-orders|role-probe|sink|grants] [--made-up agree|differ|policy|grant]',
    ),
  );
  for (const mode of ['full', 'both-orders', 'role-probe', 'sink', 'grants']) {
    assert.ok(script.includes(mode), mode);
  }
  assert.ok(script.includes('exit 2'));
  assert.ok(script.includes('{"result":"pass"'));
  assert.ok(script.includes('{"result":"fail"'));
});

test('every compose run of migrate or api has --no-deps', () => {
  const runs = commands.filter((line) => /compose run\b.*\s(migrate|api)(\s|"|$)/.test(line));
  assert.ok(runs.length > 0, 'the script runs migrate through compose run');
  for (const line of runs) assert.ok(line.includes('--no-deps'), line.trim());
});

test('never builds a URL on the live database host', () => {
  assert.equal(script.includes('@postgres:'), false);
});

test('passes database URLs through the environment, never as a value on a command line', () => {
  for (const form of ['-e DATABASE_MIGRATE_URL=', '-e DATABASE_URL=', '-e DATABASE_SYSTEM_URL=']) {
    assert.equal(script.includes(form), false, form);
  }
});

test('never removes a live volume and never traces commands', () => {
  for (const line of commands) {
    if (line.includes('down -v')) assert.match(line, /^\s*drill_compose /, line.trim());
  }
  assert.equal(script.includes('docker volume rm'), false);
  assert.equal(script.includes('set -x'), false);
  assert.equal(script.includes('-v pgdata:'), false);
});

test('names every step of the error table', () => {
  const steps = [
    'usage',
    'preflight',
    'backup',
    'wal-archive',
    'restore',
    'baseline',
    'role-probe-input',
    'both-orders-input',
    'both-orders-apply',
    'both-orders-compare',
    'sink-canary',
    'role-grants',
    'role-grants-final',
    'isolation',
    'scratch-writes',
    'migrate',
    'check-tenancy',
    'check-audit',
    'check-rls',
    'smoke',
    'sink',
    'live-untouched',
  ];
  for (const step of steps) {
    assert.ok(
      script.includes(`STEP=${step}\n`) ||
        script.includes(`STEP=${step};`) ||
        script.includes(`STEP=${step} `) ||
        script.includes(`STEP="${step}"`),
      step,
    );
  }
  // role-probe-absent, -nobypass, -nogrant and -correct are built from the state name.
  assert.ok(script.includes('STEP="role-probe-'));
});

test('the sink image is pinned and no drill container publishes a port', () => {
  const images = compose
    .split('\n')
    .filter((line) => /image:\s*(axllent\/mailpit|valkey\/valkey)/.test(line));
  assert.equal(images.length, 2);
  for (const line of images) assert.match(line, /@sha256:[0-9a-f]{64}/, line.trim());
  for (const line of commands.filter((l) => /\b(docker|compose) run\b/.test(l))) {
    assert.doesNotMatch(line, /\s-p\s|--publish/, line.trim());
  }
});

test('checks that the live ledger is unchanged', () => {
  assert.ok(script.includes('live-untouched'));
  const reads = commands.filter(
    (line) => line.includes('compose exec') && line.includes('drizzle.__drizzle_migrations'),
  );
  assert.ok(reads.length >= 2, `live ledger reads: ${reads.length}`);
});

test('the drill API runs in its own compose project and never reaches the original stack', () => {
  assert.match(compose, /^name: bos-upgrade-drill$/m);
  for (const word of ['external:', 'ports:', 'env_file', 'bos_', '@postgres:']) {
    assert.equal(compose.includes(word), false, word);
  }
  assert.doesNotMatch(compose, /^\s*-\s*[./~]/m, 'no bind mount');
  const endpoints = [...compose.matchAll(/^\s+([A-Z_]+):\s*(.+)$/gm)].filter(
    ([, key]) => key.endsWith('_URL') || key.endsWith('_HOST') || key === 'OIDC_ISSUER',
  );
  assert.ok(endpoints.length >= 5);
  for (const [, key, raw] of endpoints) {
    const value = raw.trim().replace(/^'(.*)'$/, '$1');
    // A value that is one ${DRILL_*} variable is filled by the script and checked by its isolation step.
    if (/^\$\{[A-Z_]+:\?[^}]*\}$/.test(value)) continue;
    const host = key.endsWith('_HOST')
      ? value
      : new URL(value.replace(/\$\{[^}]*\}/g, 'x')).hostname;
    assert.ok(
      host.startsWith('bos-upgrade-drill-') || host.endsWith('.invalid'),
      `${key}: ${host}`,
    );
  }
  assert.ok(script.includes('STEP=isolation'));
  assert.ok(script.includes('config --format json'));
  assert.ok(script.includes('docker network connect bos-upgrade-drill_default'));
  assert.equal(
    commands.some((line) => /compose run\b.*\sapi(\s|"|$)/.test(line)),
    false,
  );
});

test('grants are existence-aware and checked after migration', () => {
  const body = script.match(/^grant_system_role\(\) \{\n([\s\S]*?)^\}/m);
  assert.ok(body, 'grant_system_role is defined');
  assert.ok(body[1].includes('to_regclass('));
  for (const line of script.split('\n').filter((l) => l.includes('GRANT SELECT ON'))) {
    assert.ok(line.includes('to_regclass'), line.trim());
  }
  assert.ok(
    script.includes('STEP=role-grants\n') ||
      script.includes('STEP=role-grants;') ||
      script.includes('STEP=role-grants '),
  );
  assert.ok(script.includes('STEP=role-grants-final'));
});

test('readiness is judged from the API health log: db and valkey up, nothing but jwks down', async () => {
  const { spawnSync } = await import('node:child_process');
  const code = script.match(/^HEALTH_LOG_JS='([\s\S]*?)'$/m);
  assert.ok(code, 'HEALTH_LOG_JS is defined');
  const line = (result) =>
    JSON.stringify({ level: 'error', msg: `Health Check has failed! ${JSON.stringify(result)}` });
  const up = { status: 'up' };
  const jwksDown = { status: 'down', message: 'signing keys not loaded yet' };
  const judge = (input) =>
    spawnSync(process.execPath, ['-e', code[1]], { input, encoding: 'utf8' }).status;
  assert.equal(judge(line({ db: up, valkey: up, jwks: jwksDown })), 0);
  assert.equal(
    judge(`${line({ db: { status: 'down' }, valkey: up, jwks: jwksDown })}\n`),
    1,
    'db down',
  );
  assert.equal(
    judge(line({ db: up, valkey: { status: 'down' }, jwks: jwksDown })),
    1,
    'valkey down',
  );
  assert.equal(
    judge(line({ db: up, valkey: up, jwks: jwksDown, other: { status: 'down' } })),
    1,
    'other down',
  );
  assert.equal(judge(line({ valkey: up, jwks: jwksDown })), 1, 'db missing');
  assert.equal(judge(line({ db: up, valkey: up, jwks: up })), 1, 'a 503 with jwks up');
  assert.equal(judge(line({ db: up, valkey: up })), 1, 'jwks missing');
  assert.equal(judge('{"level":"info","msg":"started"}\n'), 1, 'no health line');
  assert.equal(
    judge('{"level":"error","msg":"Health Check has failed! {not json"}\n'),
    1,
    'bad JSON',
  );
  // The newest line decides.
  assert.equal(
    judge(
      `${line({ db: up, valkey: up, jwks: jwksDown })}\n${line({ db: { status: 'down' }, valkey: up })}\n`,
    ),
    1,
  );
});

test('Q12 every acldefault call casts its kind to "char", and the volume wipe first proves no container mounts it', () => {
  const calls = [...script.matchAll(/acldefault\(([\s\S]*?), [a-z]\.\w+owner\)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 2, 'table and routine grants both use acldefault');
  for (const kind of calls) assert.match(kind, /::"char"$/, kind);
  const wipe = script.match(/^wipe_drill_volume\(\) \{\n([\s\S]*?)^\}/m)?.[1] ?? '';
  const check = wipe.indexOf('--filter "volume=');
  assert.ok(check !== -1, 'the wipe lists containers mounting the volume');
  assert.ok(check < wipe.indexOf('-delete'), 'the listing comes before the delete');
});

test('Q13 table grants list only grantable relkinds, and a symlinked or non-regular lock file is refused before it is opened', () => {
  const grants = script.match(/\\echo ## table-grants\n([\s\S]*?)\\echo/)?.[1] ?? '';
  assert.match(grants, /c\.relkind IN \('r', 'p', 'v', 'm', 'f', 'S'\)/);
  const lock = '/tmp/bos-upgrade-drill.lock';
  const refuse = script.indexOf(`[[ -L ${lock} ||`);
  assert.ok(refuse !== -1, 'the lock path is checked for a symlink or non-regular file');
  assert.ok(refuse < script.indexOf(`exec 9>>${lock}`), 'the check comes before the open');
});

test('Q14 cleanup owes the drill volume a wipe only after the first wipe in restore_copy succeeded', () => {
  const restore = script.match(/^restore_copy\(\) \{\n([\s\S]*?)^\}/m)?.[1] ?? '';
  const wipe = restore.indexOf('wipe_drill_volume');
  const owed = restore.indexOf('CLEAN_NEEDED=1');
  assert.ok(wipe !== -1 && owed !== -1);
  assert.ok(owed > wipe, 'a refused first wipe must not leave a wipe for the EXIT trap');
});

test('Q11 column grants come from the column manifest and are existence-aware', () => {
  assert.ok(script.includes('SYSTEM_ROLE_SELECT_COLUMNS'), 'reads SYSTEM_ROLE_SELECT_COLUMNS');
  assert.ok(
    script
      .split('\n')
      .some((line) => line.includes('GRANT SELECT (%s) ON %s') && line.includes('to_regclass(')),
    'a column grant line guarded by to_regclass(',
  );
  assert.ok(script.includes('has_column_privilege('), 'checks the column grants after migration');
});

test('Q11b a column-granted table loses any table-wide SELECT, in every mode', () => {
  const lines = script.split('\n');
  const grant = lines.findIndex((line) => line.includes('GRANT SELECT (%s) ON %s'));
  assert.ok(
    lines[grant].indexOf('REVOKE SELECT ON %s FROM bos_system') >= 0 &&
      lines[grant].indexOf('REVOKE SELECT ON %s FROM bos_system') <
        lines[grant].indexOf('GRANT SELECT (%s) ON %s'),
    'the column grant line first revokes a table-wide SELECT left by an older provision',
  );
  assert.ok(
    script.includes('holds a table-wide SELECT'),
    'the final check refuses a table-wide SELECT on a column-granted table',
  );
});
