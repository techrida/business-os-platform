// Run: node --test .github/qa/wait-ready.test.mjs
// wait-ready.sh, run for real against stand-in processes and a local health server: the QA bring-up stops at once,
// with the worker's log, when the worker dies at boot (CP-4: a WorkerModule boot error left QA users without roles).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const script = new URL('./wait-ready.sh', import.meta.url).pathname;
/** Printed on GITHUB_ACTIONS instead of log tails; must stay free of fixture log text. */
const HOSTED_LOG_TAIL_MARKER = 'qa readiness: log tail withheld on hosted runner';
const children = [];
after(() => {
  for (const child of children) child.kill();
});

/** A process that stays up until the test ends. */
function alive() {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' });
  children.push(child);
  return child.pid;
}

/** A pid that has already exited. */
function dead() {
  return spawnSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim();
}

/** Answers /api with apiStatus and /worker with workerStatus. */
async function healthServer(apiStatus, workerStatus) {
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/api' ? apiStatus : workerStatus).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

function stack(apiPid, workerPid) {
  const dir = mkdtempSync(join(tmpdir(), 'qa-wait-ready-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.dev/logs'), { recursive: true });
  writeFileSync(join(dir, '.dev/api.pid'), `${apiPid}\n`);
  writeFileSync(join(dir, '.dev/worker.pid'), `${workerPid}\n`);
  writeFileSync(join(dir, '.dev/logs/api.log'), 'api log line\n');
  writeFileSync(
    join(dir, '.dev/logs/worker.log'),
    "Nest can't resolve dependencies of the GlPostScheduler\n",
  );
  return dir;
}

function run(dir, base, timeoutS = 2, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn('bash', [script, 'test'], {
      cwd: dir,
      env: {
        ...process.env,
        // Run the local and hosted cases the same way even when the test itself runs in Actions.
        GITHUB_ACTIONS: '',
        API_HEALTH_URL: `${base}/api`,
        WORKER_HEALTH_URL: `${base}/worker`,
        READY_TIMEOUT_S: String(timeoutS),
        READY_POLL_S: '0.2',
        ...extraEnv,
      },
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

test('passes once the API and the worker both answer 200', async () => {
  const result = await run(stack(alive(), alive()), await healthServer(200, 200));
  assert.equal(result.code, 0, result.stderr);
});

test('fails at once, with the worker log, when the worker process has exited', async () => {
  const started = Date.now();
  const result = await run(stack(alive(), dead()), await healthServer(200, 200), 30);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Worker process \(\d+\) exited while starting \(test\)/);
  assert.match(result.stderr, /GlPostScheduler/);
  assert.ok(Date.now() - started < 10_000, 'it does not wait for the timeout');
});

test('fails when the worker stays up but never reports healthy', async () => {
  const result = await run(stack(alive(), alive()), await healthServer(200, 503));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /readiness timed out \(test: api=200, worker=503\)/);
});

test('on hosted runners, worker exit omits log text and prints the inert tail marker', async () => {
  const result = await run(stack(alive(), dead()), await healthServer(200, 200), 30, {
    GITHUB_ACTIONS: 'true',
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Worker process \(\d+\) exited while starting \(test\)/);
  assert.match(result.stderr, new RegExp(HOSTED_LOG_TAIL_MARKER));
  assert.doesNotMatch(result.stderr, /GlPostScheduler/);
});

test('on hosted runners, readiness timeout keeps numeric health codes without log tails', async () => {
  const result = await run(stack(alive(), alive()), await healthServer(200, 503), 2, {
    GITHUB_ACTIONS: 'true',
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /readiness timed out \(test: api=200, worker=503\)/);
  assert.match(result.stderr, new RegExp(HOSTED_LOG_TAIL_MARKER));
  assert.doesNotMatch(result.stderr, /api log line|GlPostScheduler/);
});

test('the QA bring-up and the scan-mode switch wait on it after starting the worker', () => {
  for (const file of ['up.sh', 'scan-mode.sh']) {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    const worker = text.indexOf('apps/api/dist/worker.js');
    const wait = text.indexOf('bash .github/qa/wait-ready.sh');
    assert.ok(worker > 0, `${file} starts the worker`);
    assert.ok(wait > worker, `${file} waits for the API and the worker after starting them`);
  }
});
