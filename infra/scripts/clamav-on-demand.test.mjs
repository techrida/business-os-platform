// Run: node --test infra/scripts/clamav-on-demand.test.mjs (POSIX only: it sends SIGTERM and runs sh scripts)
// infra/clamav/on-demand.sh against a fake clamd and a fake freshclam in a temp dir. The wake listener is off
// (BOS_WAKE_LISTEN=off): the tests write the wake file themselves, as the listener does after each connection.
// The fake clamd appends to `starts` when it starts and to `stops` when it gets SIGTERM.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'clamav', 'on-demand.sh');

/** Every supervisor a test started, so afterEach can stop it and its children whatever the test did. */
const running = [];

afterEach(async () => {
  for (const { child, dir } of running.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const exited = await exitWithin(child, 3_000);
      // The supervisor runs in its own process group: this also ends a fake clamd or freshclam it left behind.
      if (!exited) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeExecutable(path, text) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** Starts the supervisor in a fresh temp dir `t`. */
function start({ signatures = true, idleSeconds = '3', freshclam = 'exec sleep 1000' } = {}) {
  const t = mkdtempSync(join(tmpdir(), 'bos-on-demand-'));
  mkdirSync(join(t, 'db'));
  if (signatures) writeFileSync(join(t, 'db', 'main.cvd'), '');
  writeExecutable(
    join(t, 'clamd'),
    [
      '#!/bin/sh',
      'echo start >> "$(dirname "$0")/starts"',
      `trap 'echo stop >> "$(dirname "$0")/stops"; exit 0' TERM`,
      'while :; do sleep 1; done',
      '',
    ].join('\n'),
  );
  // The fake freshclam appends to `freshclam-starts` each time it starts.
  writeExecutable(
    join(t, 'freshclam'),
    ['#!/bin/sh', 'echo start >> "$(dirname "$0")/freshclam-starts"', freshclam, ''].join('\n'),
  );
  const child = spawn('sh', [script], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      BOS_WAKE_LISTEN: 'off',
      BOS_WAKE_FILE: join(t, 'warm'),
      BOS_STATE_FILE: join(t, 'state'),
      BOS_PID_FILE: join(t, 'pid'),
      BOS_CLAMAV_DB: join(t, 'db'),
      BOS_CLAMD_CMD: join(t, 'clamd'),
      BOS_FRESHCLAM_CMD: join(t, 'freshclam'),
      BOS_SCANNER_IDLE_SECONDS: idleSeconds,
      BOS_TICK_SECONDS: '0.2',
      BOS_FRESHCLAM_RESTART_SECONDS: '1',
    },
  });
  child.output = '';
  child.stdout.on('data', (d) => (child.output += d));
  child.stderr.on('data', (d) => (child.output += d));
  running.push({ child, dir: t });
  return { t, child };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function read(path) {
  return existsSync(path) ? readFileSync(path, 'utf8').trim() : null;
}

function lines(path) {
  const text = read(path);
  return text === null || text === '' ? 0 : text.split('\n').length;
}

/** Polls `check` every 50 ms until it is true or `ms` passed; the last answer. */
async function until(check, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(50);
  }
  return check();
}

function exitWithin(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

const epochSeconds = () => String(Math.floor(Date.now() / 1000));

test('O1 starts clamd at boot once the signatures exist', async () => {
  const { t, child } = start();
  assert.ok(await until(() => lines(join(t, 'starts')) === 1, 2_000), child.output);
  assert.ok(await until(() => read(join(t, 'state')) === 'running', 1_000), child.output);
  assert.equal(read(join(t, 'pid')), String(child.pid));
});

test('O2 waits for the signatures before starting clamd', async () => {
  const { t, child } = start({ signatures: false });
  await sleep(1_000);
  assert.equal(existsSync(join(t, 'starts')), false, child.output);
  assert.equal(read(join(t, 'state')), 'waiting-signatures', child.output);
  writeFileSync(join(t, 'db', 'main.cvd'), '');
  assert.ok(await until(() => lines(join(t, 'starts')) === 1, 2_000), child.output);
});

test('O3 stops clamd after the idle time', async () => {
  const { t, child } = start();
  await sleep(5_000);
  assert.equal(lines(join(t, 'stops')), 1, child.output);
  assert.equal(read(join(t, 'state')), 'idle', child.output);
});

test('O4 a warm-up keeps clamd running, and wakes it after a stop', async () => {
  const { t, child } = start();
  // Kuu's case scaled down: an upload screen keeps warming the scanner, so it never stops in between.
  for (let i = 0; i < 5; i += 1) {
    writeFileSync(join(t, 'warm'), epochSeconds());
    await sleep(1_000);
  }
  assert.equal(existsSync(join(t, 'stops')), false, child.output);
  assert.ok(await until(() => read(join(t, 'state')) === 'idle', 6_000), child.output);
  writeFileSync(join(t, 'warm'), epochSeconds());
  assert.ok(await until(() => lines(join(t, 'starts')) === 2, 2_000), child.output);
});

test('O5 idle time 0 never stops clamd', async () => {
  const { t, child } = start({ idleSeconds: '0' });
  await sleep(5_000);
  assert.equal(existsSync(join(t, 'stops')), false, child.output);
  assert.equal(read(join(t, 'state')), 'running', child.output);
});

test('O6 SIGTERM stops clamd and exits 0', async () => {
  const { t, child } = start();
  assert.ok(await until(() => read(join(t, 'state')) === 'running', 2_000), child.output);
  child.kill('SIGTERM');
  assert.ok(await exitWithin(child, 3_000), child.output);
  assert.equal(child.exitCode, 0, child.output);
  assert.equal(lines(join(t, 'stops')), 1, child.output);
});

// Found in review of PR 262.
test('O7 an empty or unreadable wake file never stops clamd (a warm-up being written)', async () => {
  const { t, child } = start();
  assert.ok(await until(() => read(join(t, 'state')) === 'running', 2_000), child.output);
  writeFileSync(join(t, 'warm'), '');
  await sleep(1_000);
  writeFileSync(join(t, 'warm'), 'not a time');
  await sleep(1_000);
  assert.equal(existsSync(join(t, 'stops')), false, child.output);
  assert.equal(read(join(t, 'state')), 'running', child.output);
});

test('O8 freshclam that exits is started again, at most once per restart interval', async () => {
  const { t, child } = start({ freshclam: 'exit 1' });
  assert.ok(await until(() => lines(join(t, 'freshclam-starts')) >= 2, 4_000), child.output);
  assert.match(child.output, /on-demand: freshclam exited; starting it again/);
  // BOS_FRESHCLAM_RESTART_SECONDS is 1 here: about one start a second, not one every tick (0.2 s).
  await sleep(2_000);
  assert.ok(lines(join(t, 'freshclam-starts')) <= 6, child.output);
});

test('O9 still waiting for the signatures after the idle time is not idle', async () => {
  const { t, child } = start({ signatures: false, idleSeconds: '1' });
  await sleep(2_500);
  assert.equal(read(join(t, 'state')), 'waiting-signatures', child.output);
});
