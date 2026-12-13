// Run: node --test .github/qa/p7-skip-guard.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import P7SkipGuard, { P7_FOLDER, p7SkipProblems } from './p7-skip-guard.mjs';

test('a skipped test under e2e/p7 is a problem', () => {
  const problems = p7SkipProblems([
    {
      file: '/r/apps/workspace/e2e/p7/finance/a.spec.ts',
      title: 'pays a bill',
      outcome: 'skipped',
    },
  ]);
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('e2e/p7/finance/a.spec.ts'));
  assert.ok(problems[0].includes('"pays a bill"'));
  assert.ok(problems[0].includes('may not skip'));
});

test('a test outside e2e/p7, or a P7 test that ran, is not a problem', () => {
  const p7 = '/r/apps/workspace/e2e/p7/finance/a.spec.ts';
  assert.deepEqual(
    p7SkipProblems([
      { file: '/r/apps/workspace/e2e/overview.spec.ts', title: 'x', outcome: 'skipped' },
      { file: '/r/apps/portal/e2e/p5-09-project.spec.ts', title: 'y', outcome: 'skipped' },
      { file: p7, title: 'ran', outcome: 'expected' },
      { file: p7, title: 'failed', outcome: 'unexpected' },
      { file: p7, title: 'flaky', outcome: 'flaky' },
    ]),
    [],
  );
});

test('a portal P7 test and a Windows path count too', () => {
  const problems = p7SkipProblems([
    { file: '/r/apps/portal/e2e/p7/supply/b.spec.ts', title: 'b', outcome: 'skipped' },
    { file: 'C:\\r\\apps\\portal\\e2e\\p7\\supply\\c.spec.ts', title: 'c', outcome: 'skipped' },
  ]);
  assert.equal(problems.length, 2);
  assert.ok(problems[1].includes('e2e/p7/supply/c.spec.ts'));
});

test('the reporter fails the run on a skipped P7 test and leaves a clean run alone', (t) => {
  const fakeSuite = (tests) => ({
    allTests: () =>
      tests.map((test) => ({
        location: { file: test.file },
        titlePath: () => ['', test.title],
        outcome: () => test.outcome,
        results: [{}],
      })),
  });
  t.mock.method(console, 'error', () => {});
  const log = t.mock.method(console, 'log', () => {});
  const p7File = `/r/apps/workspace${P7_FOLDER}platform/a.spec.ts`;

  const failing = new P7SkipGuard();
  failing.onBegin({}, fakeSuite([{ file: p7File, title: 'skips', outcome: 'skipped' }]));
  assert.deepEqual(failing.onEnd({ status: 'passed' }), { status: 'failed' });
  assert.ok(
    log.mock.calls.some((call) => call.arguments[0] === 'p7 skip guard: 1 P7 tests, 1 skipped'),
  );

  const clean = new P7SkipGuard();
  clean.onBegin(
    {},
    fakeSuite([
      { file: p7File, title: 'runs', outcome: 'expected' },
      { file: '/r/apps/workspace/e2e/overview.spec.ts', title: 'old', outcome: 'skipped' },
    ]),
  );
  assert.equal(clean.onEnd({ status: 'passed' }), undefined);
  assert.ok(
    log.mock.calls.some((call) => call.arguments[0] === 'p7 skip guard: 1 P7 tests, 0 skipped'),
  );
  assert.equal(clean.printsToStdio(), false);
});

test('record mode withholds skipped-test names and keeps the count and failure status', (t) => {
  const previous = process.env.BOS_E2E_RECORD;
  process.env.BOS_E2E_RECORD = '1';
  try {
    const error = t.mock.method(console, 'error', () => {});
    const log = t.mock.method(console, 'log', () => {});
    const guard = new P7SkipGuard();
    guard.onBegin(
      {},
      {
        allTests: () => [
          {
            location: { file: `/r/apps/workspace${P7_FOLDER}finance/a.spec.ts` },
            titlePath: () => ['', 'pays a bill'],
            outcome: () => 'skipped',
            results: [{}],
          },
        ],
      },
    );
    assert.deepEqual(guard.onEnd({ status: 'passed' }), { status: 'failed' });
    // The uploaded evidence and the hosted log must not carry a file name or test title in record mode.
    assert.equal(error.mock.calls.length, 0);
    assert.ok(
      log.mock.calls.some((call) => call.arguments[0] === 'p7 skip guard: 1 P7 tests, 1 skipped'),
    );
  } finally {
    if (previous === undefined) delete process.env.BOS_E2E_RECORD;
    else process.env.BOS_E2E_RECORD = previous;
  }
});

test('a listing run (tests with no results) passes', (t) => {
  t.mock.method(console, 'error', () => {});
  const log = t.mock.method(console, 'log', () => {});
  const guard = new P7SkipGuard();
  guard.onBegin(
    {},
    {
      allTests: () => [
        {
          location: { file: `/r/apps/workspace${P7_FOLDER}platform/a.spec.ts` },
          titlePath: () => ['', 'listed'],
          outcome: () => 'skipped',
          results: [],
        },
      ],
    },
  );
  assert.equal(guard.onEnd({ status: 'passed' }), undefined);
  assert.ok(
    log.mock.calls.some((call) => call.arguments[0] === 'p7 skip guard: 0 P7 tests, 0 skipped'),
  );
});
