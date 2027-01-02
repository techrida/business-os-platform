import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  assertIsolatedEnvironment,
  ComparisonError,
  evaluate,
  formatReport,
  isLoopbackUrl,
  listingMatchesSpec,
  loadMatrix,
  pairedDeltaCi,
  parseArgs,
  parseEvidenceJsonl,
  parseListFiles,
  parseListTotal,
  parsePlaywrightReport,
  percentile,
  resultPath,
  specFileExists,
  validateEvidenceRecords,
  validateMatrix,
} from './compare.mjs';

const BASE_VARIANT = 'desktop-chromium-lan-pointer-cold';

function fixtureMatrix(overrides = {}) {
  const matrix = structuredClone(loadMatrix());
  for (const cell of matrix.browser.cells) cell.variants = [BASE_VARIANT];
  return { ...matrix, ...overrides };
}

function tempRoot(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'bos-activity-compare-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeSpecs(matrix, root) {
  for (const cell of matrix.browser.cells) {
    const app = cell.surface === 'workspace' ? 'workspace' : 'portal';
    const file = path.join(root, 'apps', app, cell.spec);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '// fixture spec\n');
  }
}

function variantRecord(matrix, cell, mode, variantId, block, index) {
  const variant = matrix.browser.variants.find((entry) => entry.id === variantId);
  const modeEntry = matrix.modes.find((entry) => entry.id === mode);
  const trafficKind = cell.activityTrafficByMode?.[mode] ?? modeEntry.activityTraffic;
  const actionTraffic =
    index === 1
      ? trafficKind === 'none'
        ? { requests: 0, accepted: 0, statuses: [] }
        : trafficKind === 'accepted'
          ? { requests: 1, accepted: 1, statuses: [200] }
          : trafficKind === 'backpressure'
            ? { requests: 1, accepted: 0, statuses: [429] }
            : { requests: 1, accepted: 0, statuses: [0] }
      : { requests: 0, accepted: 0, statuses: [] };
  return {
    v: 1,
    kind: 'action',
    cell: cell.id,
    mode,
    block,
    surface: cell.surface,
    flow: cell.flows[index % cell.flows.length],
    variant: variant.id,
    engine: variant.engine,
    device: variant.device,
    network: variant.network,
    input: variant.input,
    navigation: variant.navigation,
    action: `${cell.id}-${mode}-${block}-${index}`,
    matched: true,
    success: true,
    pageMs: 50,
    businessMs: 20,
    budgetClass: 'action',
    requestIds: [],
    activityRequests: actionTraffic.requests,
    activityBytes: actionTraffic.accepted * 1200,
    activityAccepted: actionTraffic.accepted,
    activityStatuses: actionTraffic.statuses,
  };
}

function seedResults(matrix, resultsDir, mutate = {}) {
  for (const cell of matrix.browser.cells) {
    for (const mode of matrix.modes) {
      if (!cell.modes.includes(mode.id)) continue;
      for (const variantId of cell.variants) {
        for (let block = 1; block <= matrix.blocks.required; block += 1) {
          const key = `${cell.id}/${mode.id}/${variantId}/${block}`;
          const run = {
            cell: cell.id,
            mode: mode.id,
            variant: variantId,
            block,
            expectedTests: cell.expectedTests,
            repeatEach: cell.repeatEach,
            expectedExecuted: cell.expectedTests * cell.repeatEach,
            discovered: cell.expectedTests,
            executed: cell.expectedTests * cell.repeatEach,
            passed: cell.expectedTests * cell.repeatEach,
            failed: 0,
            skipped: 0,
            total: cell.expectedTests * cell.repeatEach,
            exitStatus: 0,
            ...(mutate.run?.(key, cell, mode.id) ?? {}),
          };
          mkdirSync(path.dirname(resultPath(resultsDir, mode.id, cell.id, variantId, block, 'run.json')), { recursive: true });
          writeFileSync(resultPath(resultsDir, mode.id, cell.id, variantId, block, 'run.json'), `${JSON.stringify(run)}\n`);
          const count = mutate.actionCount?.(key, cell, mode.id) ?? 20;
          const records = [];
          for (let index = 1; index <= count; index += 1) {
            const record = variantRecord(matrix, cell, mode.id, variantId, block, index);
            Object.assign(record, mutate.record?.(key, cell, mode.id, index, record) ?? {});
            records.push(record);
          }
          const variant = matrix.browser.variants.find((entry) => entry.id === variantId);
          const browser = {
            v: 1,
            kind: 'browser',
            cell: cell.id,
            mode: mode.id,
            block,
            surface: cell.surface,
            flow: cell.flows[0],
            variant: variantId,
            engine: variant.engine,
            device: variant.device,
            network: variant.network,
            input: variant.input,
            navigation: variant.navigation,
            action: `browser-${cell.id}-${mode.id}-${block}`,
            matched: false,
            success: true,
            pageMs: 0,
            requestIds: [],
            activityRequests: 0,
            activityBytes: 0,
            activityAccepted: 0,
            activityStatuses: [],
            initialTransferBytes: 8000,
            heapBytes: 100000,
            longTasks: [],
          };
          records.push(browser);
          writeFileSync(resultPath(resultsDir, mode.id, cell.id, variantId, block, 'evidence.jsonl'), `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
        }
      }
    }
  }
}

function codes(result) {
  return result.failures.map((failure) => failure.code);
}

test('the committed matrix is valid and carries the required modes, cells, blocks and observed k6 sizes', () => {
  const matrix = loadMatrix();
  assert.equal(matrix.version, 1);
  assert.deepEqual(matrix.modes.map((mode) => mode.id), ['baseline', 'off', 'structured', 'synthetic', 'saturated', 'unreachable']);
  assert.equal(matrix.blocks.required, 3);
  assert.equal(matrix.blocks.minDistinctSuccessfulMatchedActions, 60);
  assert.deepEqual(matrix.k6.observedBatchSizesBytes, [1889, 2621]);
  assert.deepEqual(matrix.k6.concurrency, [25, 50]);
  assert.equal(matrix.k6.warmupSeconds, 120);
  assert.equal(matrix.k6.blockMinutes, 20);
  assert.equal(matrix.k6.soakMinutes, 30);
  assert.ok(matrix.browser.cells.some((cell) => cell.id === 'workspace-lead'));
  assert.ok(matrix.browser.cells.some((cell) => cell.id === 'portal-invoices'));
  assert.ok(matrix.browser.cells.some((cell) => cell.id === 'portal-vendor-quote'));
});

test('matrix validation rejects missing modes, blocks below three, missing observed batch sizes and unknown variants', () => {
  const missingMode = structuredClone(loadMatrix());
  missingMode.modes = missingMode.modes.filter((mode) => mode.id !== 'unreachable');
  assert.throws(() => validateMatrix(missingMode), /missing mode "unreachable"/);

  const shallow = structuredClone(loadMatrix());
  shallow.blocks.required = 2;
  assert.throws(() => validateMatrix(shallow), /blocks\.required must be a whole number >= 3/);

  const noObserved = structuredClone(loadMatrix());
  noObserved.k6.observedBatchSizesBytes = [1000];
  assert.throws(() => validateMatrix(noObserved), /1889 and 2621/);

  const unknownVariant = structuredClone(loadMatrix());
  unknownVariant.browser.cells[0].variants.push('missing-variant');
  assert.throws(() => validateMatrix(unknownVariant), /unknown variant missing-variant/);

  assert.throws(() => validateMatrix(null), /must be a JSON object/);
});

test('isolation refuses missing flag or URLs, non-loopback origins, credentials, paths and unreadable trust files', (t) => {
  const matrix = fixtureMatrix();
  assert.equal(isLoopbackUrl('https://app.localhost'), true);
  assert.equal(isLoopbackUrl('http://127.0.0.1:3000'), true);
  assert.equal(isLoopbackUrl('https://portal.localhost/'), true);
  assert.equal(isLoopbackUrl('https://app.example.com'), false);
  assert.equal(isLoopbackUrl('https://user:pass@app.localhost'), false);
  assert.equal(isLoopbackUrl('https://app.localhost/path'), false);
  assert.equal(isLoopbackUrl('https://app.localhost?x=1'), false);

  assert.throws(() => assertIsolatedEnvironment(matrix, {}), /ACTIVITY_COMPARE_ISOLATED=1/);
  assert.throws(
    () => assertIsolatedEnvironment(matrix, { ACTIVITY_COMPARE_ISOLATED: '1', BASE_URL: 'https://app.example.com', PORTAL_E2E_BASE_URL: 'https://portal.localhost' }),
    /BASE_URL must be an explicit loopback URL/,
  );
  assert.throws(
    () => assertIsolatedEnvironment(matrix, { ACTIVITY_COMPARE_ISOLATED: '1', BASE_URL: 'https://app.localhost', PORTAL_E2E_BASE_URL: 'https://portal.localhost' }),
    /NODE_EXTRA_CA_CERTS/,
  );
  const ca = path.join(tempRoot(t), 'ca.pem');
  writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n');
  assert.deepEqual(
    assertIsolatedEnvironment(matrix, {
      ACTIVITY_COMPARE_ISOLATED: '1',
      BASE_URL: 'https://app.localhost',
      PORTAL_E2E_BASE_URL: 'https://portal.localhost',
      NODE_EXTRA_CA_CERTS: ca,
    }),
    { baseUrl: 'https://app.localhost', portalBaseUrl: 'https://portal.localhost' },
  );
  assert.deepEqual(
    assertIsolatedEnvironment(matrix, {
      ACTIVITY_COMPARE_ISOLATED: '1',
      BASE_URL: 'http://localhost:3100',
      PORTAL_E2E_BASE_URL: 'http://localhost:3102',
    }),
    { baseUrl: 'http://localhost:3100', portalBaseUrl: 'http://localhost:3102' },
  );
});

test('Playwright list and report parsers count discovered, executed, failed and skipped tests strictly', () => {
  assert.equal(parseListTotal('e2e/a.spec.ts:1:1 › one\nTotal: 2 tests in 1 files\n'), 2);
  assert.equal(parseListTotal('no tests'), undefined);
  assert.deepEqual([...parseListFiles('e2e/activity/a.spec.ts:10:5 › alpha\ne2e/b.spec.ts:20:1 › beta\n')], ['e2e/activity/a.spec.ts', 'e2e/b.spec.ts']);
  assert.equal(listingMatchesSpec(['activity/a.spec.ts'], 'e2e/activity/a.spec.ts'), true);
  assert.equal(listingMatchesSpec(['e2e/activity/a.spec.ts'], 'e2e/activity/a.spec.ts'), true);
  assert.equal(listingMatchesSpec(['activity/b.spec.ts'], 'e2e/activity/a.spec.ts'), false);

  const report = {
    suites: [
      {
        specs: [
          {
            file: 'e2e/activity/a.spec.ts',
            tests: [
              { status: 'expected', results: [{ status: 'passed' }] },
              { status: 'skipped', results: [] },
            ],
          },
        ],
      },
    ],
    stats: { expected: 2, unexpected: 1, skipped: 1 },
  };
  const parsed = parsePlaywrightReport(JSON.stringify(report));
  assert.equal(parsed.total, 2);
  assert.equal(parsed.executed, 1);
  assert.equal(parsed.passed, 1);
  assert.equal(parsed.failed, 0);
  assert.equal(parsed.skipped, 1);
  assert.throws(() => parsePlaywrightReport('{"suites":[],"stats":{}}'), /zero tests/);
  assert.throws(() => parsePlaywrightReport('not json'), /not valid JSON/);
});

test('evidence parsing rejects malformed JSON, wrong versions and missing fields at the boundary', () => {
  assert.throws(() => parseEvidenceJsonl('not json\n'), /invalid JSON evidence/);
  assert.throws(() => parseEvidenceJsonl('{"v":2}\n'), /v=1/);
  const matrix = fixtureMatrix();
  const base = variantRecord(matrix, matrix.browser.cells[0], 'baseline', BASE_VARIANT, 1, 1);
  assert.doesNotThrow(() => validateEvidenceRecords([base], matrix, { cell: base.cell, mode: base.mode, block: 1 }));
  const missing = { ...base };
  delete missing.activityAccepted;
  assert.throws(() => validateEvidenceRecords([missing], matrix, { cell: base.cell }), /missing activityAccepted/);
  assert.throws(() => validateEvidenceRecords([{ ...base, block: 2 }], matrix, { cell: base.cell, mode: base.mode, block: 1 }), /block 2 does not match/);
});

test('paired block delta confidence interval is deterministic and asymmetric around its mean', () => {
  const ci = pairedDeltaCi([
    [10, 0],
    [12, 2],
    [14, 1],
  ]);
  assert.equal(ci.n, 3);
  assert.ok(ci.mean > 0);
  assert.ok(ci.lower < ci.mean && ci.mean < ci.upper);
  assert.ok(Math.abs(ci.upper - ci.mean - (ci.mean - ci.lower)) < 1e-9);
  assert.equal(pairedDeltaCi([[1, 0]]), null);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
  assert.equal(percentile([], 95), undefined);
});

test('a complete controlled evidence set passes the gate and reports every cell-mode-variant', (t) => {
  const matrix = fixtureMatrix();
  const root = tempRoot(t);
  const resultsDir = path.join(root, 'results');
  writeSpecs(matrix, root);
  seedResults(matrix, resultsDir);
  assert.equal(specFileExists(matrix.browser.cells[0], root), true);
  const result = evaluate({ matrix, resultsDir, root });
  assert.equal(result.ok, true, formatReport(result));
  assert.equal(result.summaries.length, matrix.browser.cells.length * matrix.modes.length);
  assert.equal(result.totalMatched, matrix.browser.cells.length * matrix.modes.length * 60);
  assert.match(formatReport(result), /activity compare: PASS/);
});

test('evaluate fails closed on skipped tests, missing evidence, empty evidence and missing runs', (t) => {
  const matrix = fixtureMatrix();
  const root = tempRoot(t);
  const resultsDir = path.join(root, 'results');
  writeSpecs(matrix, root);

  seedResults(matrix, resultsDir, { run: (key) => (key.startsWith('workspace-lead/off/') && key.endsWith('/1') ? { skipped: 1 } : {}) });
  let result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('skipped_tests'));

  rmSync(resultsDir, { recursive: true, force: true });
  seedResults(matrix, resultsDir);
  rmSync(resultPath(resultsDir, 'off', 'workspace-lead', BASE_VARIANT, 1, 'evidence.jsonl'));
  result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('missing_evidence'));

  rmSync(resultsDir, { recursive: true, force: true });
  seedResults(matrix, resultsDir);
  writeFileSync(resultPath(resultsDir, 'off', 'workspace-lead', BASE_VARIANT, 1, 'evidence.jsonl'), '');
  result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('empty_evidence'));

  rmSync(resultsDir, { recursive: true, force: true });
  seedResults(matrix, resultsDir);
  rmSync(resultPath(resultsDir, 'off', 'workspace-lead', BASE_VARIANT, 1, 'run.json'));
  result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('missing_run'));
});

test('evaluate fails closed on too few matched actions, unmatched attempts and failed attempts', (t) => {
  const matrix = fixtureMatrix();
  const root = tempRoot(t);
  const resultsDir = path.join(root, 'results');
  writeSpecs(matrix, root);

  seedResults(matrix, resultsDir, { actionCount: (key) => (key.startsWith('workspace-lead/structured/') ? 5 : 20) });
  let result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('min_matched_actions'));
  assert.ok(codes(result).includes('block_min_actions'));

  rmSync(resultsDir, { recursive: true, force: true });
  seedResults(matrix, resultsDir, {
    record: (key, cell, mode, index, record) =>
      key.startsWith('workspace-lead/off/') && index === 1 ? { matched: false } : key.startsWith('portal-invoices/off/') && index === 2 ? { success: false } : {},
  });
  result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('unmatched_attempts'));
  assert.ok(codes(result).includes('failed_attempts'));
});

test('evaluate enforces zero activity traffic when off and accepted traffic when structured or synthetic', (t) => {
  const matrix = fixtureMatrix();
  const root = tempRoot(t);
  const resultsDir = path.join(root, 'results');
  writeSpecs(matrix, root);

  seedResults(matrix, resultsDir, {
    record: (key, cell, mode, index) => (mode === 'baseline' && index === 1 ? { activityRequests: 1, activityAccepted: 1, activityStatuses: [200] } : {}),
  });
  let result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('activity_traffic_off'));

  rmSync(resultsDir, { recursive: true, force: true });
  seedResults(matrix, resultsDir, {
    record: (key, cell, mode, index) =>
      mode === 'structured' && !cell.activityTrafficByMode && index === 1
        ? { activityRequests: 1, activityAccepted: 0, activityStatuses: [200] }
        : {},
  });
  result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('activity_not_accepted'));
  assert.ok(codes(result).includes('on_traffic_not_accepted'));

  rmSync(resultsDir, { recursive: true, force: true });
  seedResults(matrix, resultsDir, {
    record: (key, cell, mode, index) => (mode === 'unreachable' && index === 1 ? { activityRequests: 1, activityAccepted: 1, activityStatuses: [200] } : {}),
  });
  result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('activity_unreachable_accepted'));
  assert.ok(codes(result).includes('activity_unreachable_success_status'));
});

test('evaluate applies absolute good budgets and paired block delta confidence intervals', (t) => {
  const matrix = fixtureMatrix();
  const root = tempRoot(t);
  const resultsDir = path.join(root, 'results');
  writeSpecs(matrix, root);

  seedResults(matrix, resultsDir, { record: (key, cell, mode) => (mode === 'off' ? { pageMs: 450 } : {}) });
  let result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('absolute_page_good'));

  rmSync(resultsDir, { recursive: true, force: true });
  seedResults(matrix, resultsDir, { record: (key, cell, mode) => (mode === 'structured' ? { pageMs: 80 } : {}) });
  result = evaluate({ matrix, resultsDir, root });
  assert.ok(codes(result).includes('paired_delta_result'));
  assert.match(formatReport(result), /rerun if noisy/);
});

test('offline expected-failure variants require an explicit failure record and no accepted activity', (t) => {
  const matrix = fixtureMatrix();
  matrix.browser.variants.push({
    id: 'offline-variant',
    engine: 'chromium',
    device: 'desktop',
    network: 'offline',
    input: 'pointer',
    navigation: 'cold',
    minActions: 0,
    expectedFailure: true,
  });
  for (const cell of matrix.browser.cells) cell.variants = ['offline-variant'];
  const root = tempRoot(t);
  const resultsDir = path.join(root, 'results');
  writeSpecs(matrix, root);
  seedResults(matrix, resultsDir, {
    actionCount: () => 1,
    record: (key, cell, mode, index, record) => ({
      ...record,
      expectedFailure: true,
      success: false,
      matched: false,
      flow: cell.flows[0],
    }),
  });
  const result = evaluate({ matrix, resultsDir, root });
  assert.ok(!codes(result).includes('expected_failure_missing'), codes(result).join(','));
  assert.ok(!codes(result).includes('unmatched_attempts'), codes(result).join(','));
});

test('CLI argument parsing and help stay explicit', () => {
  const args = parseArgs(['--matrix', 'perf/activity-matrix.json', '--mode', 'off', '--collect', '--cell', 'workspace-lead,portal-invoices', '--variant', BASE_VARIANT, '--results-dir', '/tmp/x']);
  assert.equal(args.matrix, 'perf/activity-matrix.json');
  assert.equal(args.mode, 'off');
  assert.equal(args.collect, true);
  assert.deepEqual(args.cells, ['workspace-lead', 'portal-invoices']);
  assert.deepEqual(args.variants, [BASE_VARIANT]);
  assert.throws(() => parseArgs(['--bogus']), /Unknown argument/);
  assert.throws(() => parseArgs(['--matrix']), /need a path/);
  assert.equal(loadMatrix(path.resolve('perf/activity-matrix.json')).version, 1);
});
