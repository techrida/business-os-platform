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
  const images = compose.split('\n').filter((line) => /image:\s*(axllent\/mailpit|valkey\/valkey)/.test(line));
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
