import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { MIN_SAMPLES, summarize, percentile } from './flow-summary.mjs';
import { parseTimings, parseApiLog } from './flow-backend.mjs';

const limits = {
  'approve-step-1': { page: { good: 400, poor: 500 }, backend: { good: 50, poor: 80 } },
  'submit-memo': { page: { good: 400, poor: 500 }, backend: { good: 50, poor: 80 } },
};

test('nearest rank reports p50/p95/p99 with sample size, misses and breaches', () => {
  assert.equal(percentile([], 95), undefined);
  assert.equal(percentile([100, 1, 2, 3], 50), 2);
  const rows = Array.from({ length: 20 }, (_, i) => ({
    name: 'approve-step-1',
    pageMs: (i + 1) * 30,
    ok: true,
    requestIds: [`id-${i}`],
  }));
  rows.push({ name: 'approve-step-1', pageMs: 9999, ok: false, requestIds: [] });
  const logs = rows
    .slice(0, 19)
    .map((row, i) =>
      JSON.stringify({
        msg: 'request completed',
        req: { id: row.requestIds[0], method: 'POST', url: '/v1/approvals/requests/a/actions' },
        responseTime: (i + 1) * 5,
      }),
    )
    .join('\n');
  const result = summarize(rows, parseApiLog(logs), limits);
  assert.match(
    result,
    /\| approve-step-1 \| 20 \| 1 \| 300 \| 570 \| 600 \| 400 \/ 500 \| poor \| 19 \| 1 \| 50 \| 95 \| 95 \| 50 \/ 80 \| poor \|/,
  );
  assert.match(result, /\| submit-memo \| 0 \| 0 \| n\/a/);
});

test('timing parser skips malformed records and preserves failed samples', () => {
  const row = { name: 'submit-memo', pageMs: 37, ok: false, requestIds: ['id'] };
  assert.deepEqual(
    parseTimings(
      `${JSON.stringify(row)}\n{bad\n{"name":"bad","pageMs":-3,"ok":true,"requestIds":[]}`,
    ),
    [row],
  );
});

test('CLI reads the paired files and still exits successfully when the limits are exceeded', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'flow-summary-'));
  try {
    const timing = path.join(dir, 'timing.jsonl');
    const log = path.join(dir, 'api.log');
    writeFileSync(
      timing,
      JSON.stringify({ name: 'issue-invoice', pageMs: 700, ok: true, requestIds: ['req-1'] }),
    );
    writeFileSync(
      log,
      JSON.stringify({
        msg: 'request completed',
        req: { id: 'req-1', method: 'POST', url: '/v1/invoices/a/issue' },
        responseTime: 100,
      }),
    );
    const script = (name) => fileURLToPath(new URL(name, import.meta.url));
    const config = path.join(dir, 'limits.json');
    writeFileSync(
      config,
      JSON.stringify({
        'issue-invoice': {
          source: 'browser',
          page: { good: 400, gate: 500, poor: 1000 },
          backend: { good: 50, poor: 80 },
        },
        unmeasured: { source: 'k6' },
      }),
    );
    const args = [timing, log];
    const backend = execFileSync(process.execPath, [script('./flow-backend.mjs'), ...args], {
      encoding: 'utf8',
    });
    assert.equal(JSON.parse(backend).backendMs, 100);
    const summary = execFileSync(process.execPath, [script('./flow-summary.mjs'), ...args], {
      encoding: 'utf8',
    });
    assert.match(
      summary,
      /\| issue-invoice \| 1 \| 0 \| 700 \| 700 \| 700 \| 400 \/ 1000 \| over gate \(500 ms\) \| 1 \| 0 \| 100 \| 100 \| 100 \| 50 \/ 80 \| poor \|/,
    );
    const gate = () =>
      spawnSync(process.execPath, [script('./flow-summary.mjs'), '--gate', ...args, config], {
        encoding: 'utf8',
      });
    assert.equal(gate().status, 1);
    writeFileSync(timing, '');
    writeFileSync(log, '');
    assert.equal(gate().status, 1);
    writeFileSync(
      timing,
      JSON.stringify({ name: 'issue-invoice', pageMs: 10, ok: true, requestIds: ['missing'] }),
    );
    assert.equal(gate().status, 1);
    // `count` samples of `pageMs` page time and `backendMs` backend time, the last one `slowestMs` slow on both.
    const writeSamples = (count, pageMs, backendMs, slowestMs = pageMs) => {
      const ids = Array.from({ length: count }, (_, i) => `r-${i}`);
      writeFileSync(
        timing,
        ids
          .map((id, i) =>
            JSON.stringify({
              name: 'issue-invoice',
              pageMs: i === count - 1 ? slowestMs : pageMs,
              ok: true,
              requestIds: [id],
            }),
          )
          .join('\n'),
      );
      writeFileSync(
        log,
        ids
          .map((id, i) =>
            JSON.stringify({
              msg: 'request completed',
              req: { id, method: 'POST', url: '/v1/invoices/a/issue' },
              responseTime: i === count - 1 && slowestMs !== pageMs ? slowestMs : backendMs,
            }),
          )
          .join('\n'),
      );
    };
    for (const [pageMs, backendMs, expected, grade] of [
      [400, 50, 0, 'good'],
      [500, 80, 0, 'above the good line (400 ms): Kuu decides whether to optimise'],
      [501, 50, 1, 'over gate (500 ms)'],
      [1000.01, 50, 1, 'poor'],
    ]) {
      writeSamples(MIN_SAMPLES, pageMs, backendMs);
      const result = gate();
      assert.equal(result.status, expected);
      assert.ok(result.stdout.includes(`400 / 1000 | ${grade} |`));
    }

    // One sample short, all fast: the gate neither passes nor grades the flow.
    writeSamples(MIN_SAMPLES - 1, 100, 20);
    let result = gate();
    assert.equal(result.status, 1);
    assert.ok(
      result.stdout.includes(
        `400 / 1000 | not enough samples (${MIN_SAMPLES - 1} of ${MIN_SAMPLES}) |`,
      ),
    );
    assert.ok(
      result.stdout.includes(
        `50 / 80 | not enough samples (${MIN_SAMPLES - 1} of ${MIN_SAMPLES}) |`,
      ),
    );
    // One sample short with one slow one: still "not enough samples", never "poor".
    writeSamples(MIN_SAMPLES - 1, 100, 20, 2000);
    result = gate();
    assert.equal(result.status, 1);
    assert.ok(!result.stdout.includes('| poor |'));
    assert.ok(
      result.stdout.includes(
        `400 / 1000 | not enough samples (${MIN_SAMPLES - 1} of ${MIN_SAMPLES}) |`,
      ),
    );
    // Enough samples with one slow one: the slow moment alone does not decide the flow.
    writeSamples(MIN_SAMPLES, 100, 20, 2000);
    result = gate();
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes('400 / 1000 | good |'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Runs the CLI gate on one gated browser flow whose samples have the given page and backend times. */
function gateOn(samples) {
  const dir = mkdtempSync(path.join(tmpdir(), 'flow-gate-'));
  try {
    const timing = path.join(dir, 'timing.jsonl');
    const log = path.join(dir, 'api.log');
    const config = path.join(dir, 'limits.json');
    writeFileSync(
      timing,
      samples
        .map(({ pageMs }, i) =>
          JSON.stringify({ name: 'approve-step-1', pageMs, ok: true, requestIds: [`r-${i}`] }),
        )
        .join('\n'),
    );
    writeFileSync(
      log,
      samples
        .map(({ backendMs }, i) =>
          JSON.stringify({
            msg: 'request completed',
            req: { id: `r-${i}`, method: 'POST', url: '/v1/approvals/requests/a/actions' },
            responseTime: backendMs,
          }),
        )
        .join('\n'),
    );
    writeFileSync(
      config,
      JSON.stringify({
        'approve-step-1': {
          source: 'browser',
          page: { good: 400, gate: 500, poor: 1000 },
          backend: { good: 50, poor: 80 },
        },
      }),
    );
    const script = fileURLToPath(new URL('./flow-summary.mjs', import.meta.url));
    return spawnSync(process.execPath, [script, '--gate', timing, log, config], {
      encoding: 'utf8',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `count` samples at 200 ms page and 30 ms backend, of which the last `slow` are slow on both. */
const samplesWithSlow = (count, slow, pageMs = 600, backendMs = 96) =>
  Array.from({ length: count }, (_, i) =>
    i >= count - slow ? { pageMs, backendMs } : { pageMs: 200, backendMs: 30 },
  );

test('at the minimum sample count, three slow runner moments do not fail the gate but 10% slow does', () => {
  // The noise seen on CI: one to three slow samples (page 527-546 ms, backend 96 ms). With at least 60 samples
  // nearest-rank p95 is the 57th, so the slowest three cannot decide a flow.
  let result = gateOn(samplesWithSlow(MIN_SAMPLES, 3));
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /\| approve-step-1 \| \d+ \| 0 \| 200 \| 200 \|/);
  // A real regression: a tenth of the samples over the page gate and the backend poor line.
  result = gateOn(samplesWithSlow(MIN_SAMPLES, Math.ceil(MIN_SAMPLES / 10)));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /400 \/ 1000 \| over gate \(500 ms\) \|/);
  assert.match(result.stdout, /50 \/ 80 \| poor \|/);
});

test('at the minimum sample count, 10% slow on the page alone or on the backend alone fails the gate', () => {
  const tenth = Math.ceil(MIN_SAMPLES / 10);
  let result = gateOn(samplesWithSlow(MIN_SAMPLES, tenth, 600, 30));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /400 \/ 1000 \| over gate \(500 ms\) \|/);
  assert.match(result.stdout, /50 \/ 80 \| good \|/);
  result = gateOn(samplesWithSlow(MIN_SAMPLES, tenth, 200, 96));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /400 \/ 1000 \| good \|/);
  assert.match(result.stdout, /50 \/ 80 \| poor \|/);
});

test('the gate refuses a flow with fewer than 60 samples, however fast', () => {
  const result = gateOn(samplesWithSlow(59, 0));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /400 \/ 1000 \| not enough samples \(59 of 60\) \|/);
  assert.match(result.stdout, /50 \/ 80 \| not enough samples \(59 of 60\) \|/);
  assert.equal(gateOn(samplesWithSlow(60, 0)).status, 0);
});

test('the gate counts distinct attempts: a row recorded twice is one sample', () => {
  const gated = {
    'approve-step-1': {
      source: 'browser',
      page: { good: 400, gate: 500, poor: 1000 },
      backend: { good: 50, poor: 80 },
    },
  };
  // Every attempt also carries a request ID shared by all of them (a cached page asset), which says nothing about
  // which attempt a row is.
  const attempts = Array.from({ length: MIN_SAMPLES / 2 }, (_, i) => ({
    name: 'approve-step-1',
    pageMs: 200 + i,
    ok: true,
    requestIds: ['shared-asset', `action-${i}`],
  }));
  const log = parseApiLog(
    attempts
      .map((_, i) =>
        JSON.stringify({
          msg: 'request completed',
          req: { id: `action-${i}`, method: 'POST', url: '/v1/approvals/requests/a/actions' },
          responseTime: 30,
        }),
      )
      .join('\n'),
  );
  const half = MIN_SAMPLES / 2;
  const twice = summarize([...attempts, ...attempts], log, gated);
  assert.match(twice, new RegExp(`\\| approve-step-1 \\| ${half} \\| 0 \\|`));
  assert.ok(twice.includes(`400 / 1000 | not enough samples (${half} of ${MIN_SAMPLES}) |`));
  assert.ok(twice.includes(`50 / 80 | not enough samples (${half} of ${MIN_SAMPLES}) |`));
  // The CLI gate refuses the same doubled file.
  const dir = mkdtempSync(path.join(tmpdir(), 'flow-twice-'));
  try {
    const timing = path.join(dir, 'timing.jsonl');
    const apiLog = path.join(dir, 'api.log');
    const config = path.join(dir, 'limits.json');
    writeFileSync(timing, [...attempts, ...attempts].map((row) => JSON.stringify(row)).join('\n'));
    writeFileSync(
      apiLog,
      attempts
        .map((_, i) =>
          JSON.stringify({
            msg: 'request completed',
            req: { id: `action-${i}`, method: 'POST', url: '/v1/approvals/requests/a/actions' },
            responseTime: 30,
          }),
        )
        .join('\n'),
    );
    writeFileSync(config, JSON.stringify(gated));
    const script = fileURLToPath(new URL('./flow-summary.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script, '--gate', timing, apiLog, config], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, result.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Distinct attempts that share an incidental request ID still count one each.
  const distinct = Array.from({ length: MIN_SAMPLES }, (_, i) => ({
    name: 'approve-step-1',
    pageMs: 200,
    ok: true,
    requestIds: ['shared-asset', `action-${i}`],
  }));
  const distinctLog = parseApiLog(
    distinct
      .map((_, i) =>
        JSON.stringify({
          msg: 'request completed',
          req: { id: `action-${i}`, method: 'POST', url: '/v1/approvals/requests/a/actions' },
          responseTime: 30,
        }),
      )
      .join('\n'),
  );
  assert.match(
    summarize(distinct, distinctLog, gated),
    new RegExp(
      `\\| approve-step-1 \\| ${MIN_SAMPLES} \\| 0 \\| 200 \\| 200 \\| 200 \\| 400 / 1000 \\| good \\|`,
    ),
  );
});

test('k6 flow tags have the configured backend fail lines', async () => {
  globalThis.__ENV = {};
  try {
    const { readFileSync } = await import('node:fs');
    globalThis.open = () => readFileSync(new URL('./flow-limits.json', import.meta.url), 'utf8');
    const { flowThresholds } = await import('../../perf/k6/thresholds.js');
    const flows = JSON.parse(globalThis.open());
    const thresholds = flowThresholds(Object.keys(flows));
    for (const [flow, limits] of Object.entries(flows)) {
      assert.deepEqual(thresholds[`http_req_duration{flow:${flow}}`], [
        `p(95)<=${limits.backend.poor}`,
      ]);
      assert.deepEqual(thresholds[`http_reqs{flow:${flow}}`], ['count>0']);
    }
  } finally {
    delete globalThis.open;
    delete globalThis.__ENV;
  }
});
