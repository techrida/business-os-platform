// Run: node --test tools/qa-report-evidence.test.mjs
//
// The module records evidence at the Playwright reporter boundary and publishes only allowlisted categories, counts,
// opaque test ids and durations. These tests cover the collector's fail-safe behavior and drive the real installed
// Playwright runner with a temporary config/spec (no browser fixture) under a path with spaces.
//
// Fail-before proof against the previous module (no reporter export, so the boundary test is red):
//   git show HEAD:.github/qa/qa-report-evidence.mjs > /tmp/qa-report-evidence-old.mjs
//   QA_EVIDENCE_MODULE=/tmp/qa-report-evidence-old.mjs node --test --test-name-pattern='real Playwright reporter' tools/qa-report-evidence.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const repoModule = path.join(repoRoot, '.github/qa/qa-report-evidence.mjs');
// Overridable so the fail-before run can point at the previous module extracted with `git show`.
const cliModule = path.resolve(process.env.QA_EVIDENCE_MODULE ?? repoModule);
const impl = await import(pathToFileURL(repoModule).href);
const FORMAT = 'qa-report-evidence/1';

const MARKER = {
  title: 'MARKER-TITLE-7f3a',
  error: 'MARKER-ERROR-7f3a',
  step: 'MARKER-STEP-7f3a',
  annotation: 'MARKER-ANNOTATION-7f3a',
  attachment: 'MARKER-ATTACHMENT-7f3a',
  path: 'MARKER-PATH-7f3a',
  redirect: 'MARKER-REDIRECT-7f3a',
  body: 'MARKER-BODY-7f3a',
};
const MARKERS = Object.values(MARKER);

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

function relativeFiles(out) {
  return filesUnder(out)
    .map((file) => path.relative(out, file).split(path.sep).join('/'))
    .sort();
}

function readBundle(out) {
  return relativeFiles(out)
    .map((file) => `${file}\n${readFileSync(path.join(out, file), 'utf8')}`)
    .join('\n');
}

function assertNoMarkers(text, where) {
  for (const marker of MARKERS) assert.ok(!text.includes(marker), `${marker} leaked into ${where}`);
}

function runCli(root, out, lane = 'specs-1') {
  return spawnSync(process.execPath, [cliModule, '--root', root, '--lane', lane, '--out', out], {
    encoding: 'utf8',
  });
}

function makeRoot() {
  return mkdtempSync(path.join(tmpdir(), 'qa-evidence-'));
}

function writeInput(root, record) {
  const dir = path.join(root, '.dev/qa-report-inputs');
  mkdirSync(dir, { recursive: true });
  const name = `${randomUUID()}.json`;
  writeFileSync(path.join(dir, name), JSON.stringify(record));
  return name;
}

function testRecord(overrides = {}) {
  return {
    id: createHash('sha256').update(randomUUID()).digest('hex').slice(0, 16),
    outcome: 'expected',
    status: 'passed',
    durationMs: 10,
    retries: 0,
    errorCategory: 'none',
    withheldAttachments: 0,
    ...overrides,
  };
}

function runRecord(overrides = {}) {
  return {
    format: FORMAT,
    status: 'passed',
    durationMs: 1_000,
    infrastructureErrors: 0,
    tests: [testRecord()],
    ...overrides,
  };
}

test('the collector rebuilds input from the allowlist and drops every extra field', () => {
  const root = makeRoot();
  const injected = {
    title: MARKER.title,
    error: MARKER.error,
    file: MARKER.path,
    path: MARKER.path,
    step: MARKER.step,
    annotation: MARKER.annotation,
    attachment: MARKER.attachment,
    redirect: `https://auth.localhost/x?code=${MARKER.redirect}`,
  };
  writeInput(root, {
    ...runRecord({ tests: [{ ...testRecord(), ...injected }] }),
    ...injected,
  });
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.deepEqual(Object.keys(summary).sort(), [
    'counts',
    'errorCategories',
    'evidence',
    'lane',
    'runs',
  ]);
  assert.deepEqual(Object.keys(summary.runs[0]).sort(), [
    'counts',
    'durationMs',
    'errorCategories',
    'status',
    'tests',
  ]);
  assert.deepEqual(Object.keys(summary.runs[0].tests[0]).sort(), [
    'durationMs',
    'errorCategory',
    'id',
    'outcome',
    'retries',
    'status',
    'withheldAttachments',
  ]);
  assertNoMarkers(
    `${result.stdout}${result.stderr}${readBundle(out)}`,
    'the summary and CLI output',
  );
  assert.deepEqual(relativeFiles(out), ['summary.json', 'summary.md']);
  rmSync(root, { recursive: true, force: true });
});

test('counts keep statusless unexpected, missing results, retries and flaky apart', () => {
  const root = makeRoot();
  writeInput(
    root,
    runRecord({
      tests: [
        testRecord({ outcome: 'expected', status: 'passed' }),
        // Statusless unexpected: no failed result status, but the test outcome is unexpected. It is a failure.
        testRecord({ outcome: 'unexpected', status: 'missing' }),
        testRecord({
          outcome: 'unexpected',
          status: 'failed',
          retries: 1,
          errorCategory: 'assertion',
        }),
        testRecord({ outcome: 'flaky', status: 'passed', retries: 1 }),
        testRecord({ outcome: 'skipped', status: 'skipped' }),
        testRecord({ outcome: 'missing', status: 'missing' }),
      ],
    }),
  );
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.counts, {
    runs: 1,
    tests: 6,
    passed: 1,
    failed: 2,
    flaky: 1,
    skipped: 1,
    missingResults: 1,
    retries: 2,
    infrastructureErrors: 0,
    withheldAttachments: 0,
  });
  assert.equal(summary.errorCategories.assertion, 1);
  rmSync(root, { recursive: true, force: true });
});

test('every invocation is retained, including repeated passes of the same test', () => {
  const root = makeRoot();
  const id = createHash('sha256').update('same-test').digest('hex').slice(0, 16);
  writeInput(root, runRecord({ tests: [testRecord({ id })] }));
  writeInput(
    root,
    runRecord({
      status: 'failed',
      tests: [
        testRecord({ id, outcome: 'unexpected', status: 'failed', errorCategory: 'timeout' }),
      ],
    }),
  );
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.counts.runs, 2);
  assert.equal(summary.counts.tests, 2);
  assert.equal(summary.counts.failed, 1);
  assert.deepEqual(
    summary.runs.map((run) => run.tests[0].id),
    [id, id],
  );
  assert.deepEqual(summary.runs.map((run) => run.status).sort(), ['failed', 'passed']);
  rmSync(root, { recursive: true, force: true });
});

test('infrastructure errors are published only as an allowlisted category count', () => {
  const root = makeRoot();
  writeInput(
    root,
    runRecord({
      status: 'failed',
      infrastructureErrors: 2,
      tests: [
        testRecord({
          outcome: 'unexpected',
          status: 'failed',
          errorCategory: 'infrastructure-error',
        }),
      ],
    }),
  );
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.counts.infrastructureErrors, 2);
  assert.equal(summary.errorCategories['infrastructure-error'], 3);
  assertNoMarkers(
    `${result.stdout}${result.stderr}${readBundle(out)}`,
    'the summary and CLI output',
  );
  rmSync(root, { recursive: true, force: true });
});

test('withheld attachments are counted, never listed or read', () => {
  const root = makeRoot();
  writeInput(root, runRecord({ tests: [testRecord({ withheldAttachments: 3 })] }));
  const out = path.join(root, 'out');
  const result = runCli(root, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.counts.withheldAttachments, 3);
  const text = readBundle(out);
  assert.ok(!text.includes(MARKER.attachment));
  assert.ok(!text.includes('trace'));
  rmSync(root, { recursive: true, force: true });
});

test('no input is an explicit missing state, not a zero-complete claim', () => {
  const root = makeRoot();
  const out = path.join(root, 'out');
  const result = runCli(root, out, 'fixtures');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.deepEqual(summary, { lane: 'fixtures', evidence: 'missing', counts: null, runs: [] });
  const markdown = readFileSync(path.join(out, 'summary.md'), 'utf8');
  assert.match(markdown, /MISSING/);
  assert.doesNotMatch(markdown, /0 passed/);
  assert.deepEqual(relativeFiles(out), ['summary.json', 'summary.md']);
  rmSync(root, { recursive: true, force: true });
});

test('malformed input is rejected with one constant category and publishes nothing', () => {
  const cases = [
    { name: 'not json', body: `{ ${MARKER.error}` },
    { name: 'wrong format', record: runRecord({ format: 'playwright-html' }) },
    { name: 'run status', record: runRecord({ status: `passed ${MARKER.title}` }) },
    { name: 'run duration', record: runRecord({ durationMs: -1 }) },
    { name: 'run duration type', record: runRecord({ durationMs: MARKER.path }) },
    { name: 'infra count', record: runRecord({ infrastructureErrors: -2 }) },
    { name: 'tests type', record: runRecord({ tests: [MARKER.title] }) },
    { name: 'test id', record: runRecord({ tests: [testRecord({ id: MARKER.title })] }) },
    { name: 'test outcome', record: runRecord({ tests: [testRecord({ outcome: MARKER.title })] }) },
    { name: 'test status', record: runRecord({ tests: [testRecord({ status: MARKER.title })] }) },
    { name: 'test duration', record: runRecord({ tests: [testRecord({ durationMs: -5 })] }) },
    { name: 'retries', record: runRecord({ tests: [testRecord({ retries: -1 })] }) },
    {
      name: 'error category',
      record: runRecord({ tests: [testRecord({ errorCategory: MARKER.error })] }),
    },
    {
      name: 'attachment count',
      record: runRecord({ tests: [testRecord({ withheldAttachments: MARKER.attachment })] }),
    },
  ];
  for (const item of cases) {
    const root = makeRoot();
    if (item.body) {
      const dir = path.join(root, '.dev/qa-report-inputs');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `${randomUUID()}.json`), item.body);
    } else {
      writeInput(root, item.record);
    }
    const out = path.join(root, 'out');
    const result = runCli(root, out);
    const text = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 1, item.name);
    assert.match(text, /input is invalid/, item.name);
    assertNoMarkers(text, `${item.name} output`);
    assert.ok(!text.includes(root), `${item.name} echoed the workspace path`);
    assert.ok(!existsSync(out), `${item.name} published a bundle`);
    rmSync(root, { recursive: true, force: true });
  }
});

test('an untrusted lane is mapped to the unknown label, never echoed', () => {
  const root = makeRoot();
  writeInput(root, runRecord());
  const out = path.join(root, 'out');
  const result = runCli(root, out, `${MARKER.title}\n# injected`);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.lane, 'unknown');
  assertNoMarkers(`${result.stdout}${result.stderr}${readBundle(out)}`, 'the lane output');
  rmSync(root, { recursive: true, force: true });
});

test('known lane labels are published as-is', () => {
  for (const lane of [
    'fixtures',
    'specs-1',
    'specs-2',
    'quarantined--',
    'smoke-firefox',
    'smoke-webkit',
  ]) {
    const root = makeRoot();
    writeInput(root, runRecord());
    const out = path.join(root, 'out');
    const result = runCli(root, out, lane);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
    assert.equal(summary.lane, lane);
    rmSync(root, { recursive: true, force: true });
  }
});

test('the collector is callable in-process with the same result', () => {
  assert.equal(typeof impl.collectEvidence, 'function');
  const root = makeRoot();
  writeInput(root, runRecord());
  const out = path.join(root, 'out');
  const summary = impl.collectEvidence({ root, lane: 'specs-1', outDir: out });
  assert.equal(summary.evidence, 'present');
  assert.equal(summary.counts.tests, 1);
  rmSync(root, { recursive: true, force: true });
});

const workspacePackage = path.join(repoRoot, 'apps/workspace/package.json');
let playwrightCli;
try {
  playwrightCli = createRequire(workspacePackage).resolve('@playwright/test/cli');
} catch {
  playwrightCli = undefined;
}
const boundarySkip = playwrightCli
  ? false
  : 'the workspace Playwright runner is not installed; run pnpm install --frozen-lockfile';

function boundaryFixture() {
  const parent = path.join(repoRoot, 'apps/workspace/.dev');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(path.join(parent, 'qa evidence '));
  const specs = path.join(root, 'specs');
  mkdirSync(specs, { recursive: true });
  writeFileSync(
    path.join(specs, 'synthetic.spec.mjs'),
    `import { test, expect } from '@playwright/test';

test('a sale is listed ${MARKER.title}', async ({}, testInfo) => {
  testInfo.annotations.push({ type: 'redirect', description: 'https://auth.localhost/ui/v2/login?code=${MARKER.annotation}' });
  await testInfo.attach('screenshot ${MARKER.attachment}', {
    body: Buffer.from('${MARKER.body}'),
    contentType: 'image/png',
  });
});

test('an indirect sign-in redirect does not make the title unsafe', async () => {
  throw new Error('indirect sign-in redirect https://auth.localhost/ui/v2/login?code=${MARKER.redirect}');
});

test('a failed check ${MARKER.error}', async () => {
  expect(1, '${MARKER.error}').toBe(2);
});

test.skip('a skipped check ${MARKER.step}', async () => {});
`,
  );
  writeFileSync(
    path.join(root, 'global-setup.mjs'),
    `export default async function globalSetup() {
  throw new Error('setup failed ${MARKER.redirect}');
}
`,
  );
  const inputDir = path.join(root, '.dev', 'qa-report-inputs');
  return { root, inputDir, specs };
}

function writeBoundaryConfig(root, { globalSetup = false } = {}) {
  const config = path.join(root, 'playwright.config.mjs');
  writeFileSync(
    config,
    `export default {
  testDir: './specs',
  fullyParallel: false,
  workers: 1,
  ${globalSetup ? "globalSetup: './global-setup.mjs'," : ''}
  reporter: [[${JSON.stringify(cliModule)}, { outputDir: ${JSON.stringify(path.join(root, '.dev', 'qa-report-inputs'))} }]],
};
`,
  );
  return config;
}

function runBoundary(root, config, args = [], { ci = true } = {}) {
  const env = { ...process.env };
  if (ci) env.CI = '1';
  else delete env.CI;
  return spawnSync(process.execPath, [playwrightCli, 'test', '--config', config, ...args], {
    cwd: root,
    encoding: 'utf8',
    env,
  });
}

function collectBoundary(root, out) {
  return runCli(root, out, 'specs-1');
}

test(
  'the real Playwright reporter publishes only counts, categories and opaque ids',
  { skip: boundarySkip },
  () => {
    const { root } = boundaryFixture();
    const config = writeBoundaryConfig(root);
    try {
      const first = runBoundary(root, config, ['--repeat-each=2']);
      assert.equal(first.status, 1, first.stderr || first.stdout);
      assertNoMarkers(
        `${first.stdout}${first.stderr}`,
        'the first Playwright run output (dot reporter path)',
      );
      // No CI env: without stdio ownership Playwright adds the line reporter, which prints titles.
      const second = runBoundary(root, config, [], { ci: false });
      assert.equal(second.status, 1, second.stderr || second.stdout);
      assertNoMarkers(
        `${second.stdout}${second.stderr}`,
        'the second Playwright run output (line reporter path)',
      );
      assert.equal(filesUnder(path.join(root, '.dev/qa-report-inputs')).length, 2);

      const out = path.join(root, 'out');
      const collected = collectBoundary(root, out);
      assert.equal(collected.status, 0, collected.stderr || collected.stdout);
      const raw = readBundle(out);
      assertNoMarkers(`${collected.stdout}${collected.stderr}${raw}`, 'the collector output');

      const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
      assert.equal(summary.evidence, 'present');
      assert.equal(summary.counts.runs, 2);
      // First run repeats all four cases twice (8 tests); the second run runs them once (4 tests).
      assert.equal(summary.counts.tests, 12);
      assert.equal(summary.counts.passed, 3);
      assert.equal(summary.counts.failed, 6);
      assert.equal(summary.counts.skipped, 3);
      assert.equal(summary.counts.missingResults, 0);
      // One manual attachment per passing repeat plus Playwright's own error-context file per failing result.
      assert.equal(summary.counts.withheldAttachments, 9);
      assert.equal(summary.counts.flaky, 0);
      assert.deepEqual(relativeFiles(out), ['summary.json', 'summary.md']);

      const ids = summary.runs.flatMap((run) => run.tests.map((entry) => entry.id));
      assert.equal(ids.length, 12);
      for (const id of ids) assert.match(id, /^[0-9a-f]{16}$/);
      // The same test keeps the same opaque id across invocations; repeat indexes keep the repeats distinct.
      const repeatedRun = summary.runs.find((run) => run.tests.length === 8);
      const singleRun = summary.runs.find((run) => run.tests.length === 4);
      assert.ok(repeatedRun && singleRun);
      const firstIds = repeatedRun.tests.map((entry) => entry.id);
      assert.equal(new Set(firstIds).size, 8);
      for (const id of singleRun.tests.map((entry) => entry.id)) {
        assert.ok(firstIds.includes(id));
      }

      // The raw reporter input stays on the runner.
      assert.ok(!existsSync(path.join(out, 'qa-report-inputs')));
      for (const file of filesUnder(out))
        assert.ok(file.endsWith('summary.json') || file.endsWith('summary.md'));

      // A real runner cannot produce an unexpected outcome without a result status. Drive the reporter's own
      // classification directly: it must still count a failure, keep the status missing, and use an enum category.
      const syntheticRoot = makeRoot();
      const reporter = new impl.default({
        outputDir: path.join(syntheticRoot, '.dev/qa-report-inputs'),
      });
      reporter.onBegin(
        {},
        {
          allTests: () => [
            {
              id: 'statusless',
              repeatEachIndex: 0,
              results: [{ status: undefined, duration: 2, attachments: [] }],
              outcome: () => 'unexpected',
            },
          ],
        },
      );
      reporter.onEnd({ status: 'failed', duration: 3 });
      const synthetic = impl.collectEvidence({
        root: syntheticRoot,
        lane: 'specs-1',
        outDir: path.join(syntheticRoot, 'out'),
      });
      assert.equal(synthetic.counts.failed, 1);
      assert.equal(synthetic.counts.missingResults, 0);
      assert.equal(synthetic.runs[0].tests[0].outcome, 'unexpected');
      assert.equal(synthetic.runs[0].tests[0].status, 'missing');
      assert.equal(synthetic.runs[0].tests[0].errorCategory, 'unknown');
      rmSync(syntheticRoot, { recursive: true, force: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  'a global setup failure is counted as an infrastructure error with no free text',
  { skip: boundarySkip },
  () => {
    const { root } = boundaryFixture();
    const config = writeBoundaryConfig(root, { globalSetup: true });
    try {
      const run = runBoundary(root, config);
      assert.equal(run.status, 1, run.stderr || run.stdout);
      assertNoMarkers(`${run.stdout}${run.stderr}`, 'the global setup run output');
      const out = path.join(root, 'out');
      const collected = collectBoundary(root, out);
      assert.equal(collected.status, 0, collected.stderr || collected.stdout);
      const raw = readBundle(out);
      assertNoMarkers(`${collected.stdout}${collected.stderr}${raw}`, 'the collector output');
      const summary = JSON.parse(readFileSync(path.join(out, 'summary.json'), 'utf8'));
      assert.equal(summary.evidence, 'present');
      assert.ok(summary.counts.infrastructureErrors >= 1);
      assert.ok(summary.errorCategories['infrastructure-error'] >= 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
