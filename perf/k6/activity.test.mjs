import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const matrix = JSON.parse(readFileSync(new URL('../activity-matrix.json', import.meta.url), 'utf8'));
const source = readFileSync(new URL('./activity.js', import.meta.url), 'utf8');

function constant(name) {
  const match = new RegExp(`const ${name} = ([^;]+);`).exec(source);
  assert.ok(match, `${name} is defined`);
  return match[1].trim();
}

test('activity.js mirrors the matrix workload timings, concurrency, roles and observed batch sizes', () => {
  assert.equal(Number(constant('WARMUP_SECONDS')), matrix.k6.warmupSeconds);
  assert.equal(Number(constant('BLOCK_MINUTES')), matrix.k6.blockMinutes);
  assert.equal(Number(constant('SOAK_MINUTES')), matrix.k6.soakMinutes);
  assert.equal(Number(constant('EVENTS_PER_BATCH')), matrix.k6.eventsPerBatch);
  assert.deepEqual(JSON.parse(constant('OBSERVED_BATCH_SIZES_BYTES')), matrix.k6.observedBatchSizesBytes);
  assert.equal(Number(constant('NORMAL_EVENTS_PER_SECOND')), matrix.k6.normalEventsPerSecond);
  assert.equal(Number(constant('SUSTAINED_EVENTS_PER_SECOND')), matrix.k6.sustainedEventsPerSecond);
  assert.equal(Number(constant('BURST_MULTIPLIER')), matrix.k6.burstMultiplier);
  assert.equal(Number(constant('BURSTS')), matrix.k6.bursts);
  assert.equal(Number(constant('MAX_INGEST_P95_MS')), matrix.k6.ingestP95Ms);
  assert.equal(Number(constant('MAX_INGEST_ERROR_RATE')), matrix.k6.ingestErrorRate);
  assert.match(source, /K6_STAFF must be 25 or 50/);
  assert.match(source, /\[25, 50\]\.includes\(staff\)/);
  assert.match(source, /const staffRoles = \['founder', 'sales', 'accountant', 'finance', 'management', 'procurement', 'warehouse'\]/);
  assert.match(source, /customer_user/);
  assert.match(source, /vendor_user/);
});

test('activity.js sends Contract v1 batches with observed sizes and a fail-closed mode expectation', () => {
  assert.match(source, /'activity batch status allowed'/);
  assert.match(source, /v: 1/);
  assert.match(source, /EVENTS_PER_BATCH/);
  assert.match(source, /if \(body\.length !== targetBytes\) fail/);
  assert.match(source, /K6_ACTIVITY_EXPECT must be none, accepted, backpressure or failed/);
  assert.match(source, /K6_ACTIVITY_PHASE must be one of/);
  assert.match(source, /post\(leaseUrl/);
  assert.match(source, /telemetry\/activity\/lease/);
  assert.match(source, /http\.post\(target\.endpoint/);
  assert.match(source, /cookie: target\.cookie/);
  assert.match(source, /origin: target\.origin/);
  assert.doesNotMatch(source, /console\.log|print\(/);
  assert.doesNotMatch(source, /K6_PERF/);
});

test('activity.js covers 120 s warmup, 20 min blocks, burst multiplier, soak and ingest thresholds', () => {
  assert.match(source, /staff_warmup/);
  assert.match(source, /activity_warmup/);
  assert.match(source, /startTime: warmup/);
  assert.match(source, /phase === 'soak'/);
  assert.match(source, /phase === 'burst'/);
  assert.match(source, /http_req_failed\{flow:activity-batch\}/);
  assert.match(source, /http_req_duration\{flow:activity-batch\}/);
  assert.match(source, /http_reqs\{flow:activity-batch\}/);
  assert.match(source, /summaryTrendStats/);
});
