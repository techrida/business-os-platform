// Run: node --test tools/qa-spec-counts.test.mjs
// A mistyped spec filter makes both Playwright steps pass with no tests (--pass-with-no-tests). The check must fail then.
import assert from 'node:assert/strict';
import { partition, matrix, readSpecSeconds, smokeRuns, SMOKE_JOBS } from './qa-shards.mjs';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkLists,
  decide,
  filterCounts,
  parseSpecFiles,
  parseTotal,
  skipPattern,
  timingRuns,
  withoutTiming,
} from '../.github/qa/spec-counts.mjs';

test('parseTotal reads the last Total line of a --list output', () => {
  assert.equal(parseTotal('Listing tests:\n  a.spec.ts:1:1 › x\nTotal: 37 tests in 6 files\n'), 37);
  assert.equal(parseTotal('Listing tests:\nTotal: 0 tests in 0 files'), 0);
  assert.equal(parseTotal('Total: 1 test in 1 file\n'), 1);
  assert.equal(parseTotal('no summary'), undefined);
});

test('a filter that matches no test in either suite fails', () => {
  const v = decide({ filter: 'p4/lst-filters', wsTotal: 0, portalTotal: 0 });
  assert.equal(v.ok, false);
  assert.match(v.message, /p4\/lst-filters/);
});

test('a filter that matches in one suite only passes (the other step is meant to be empty)', () => {
  assert.equal(decide({ filter: 'p4/list-filters', wsTotal: 5, portalTotal: 0 }).ok, true);
  assert.equal(decide({ filter: 'journey-11', wsTotal: 0, portalTotal: 3 }).ok, true);
});

/**
 * A stand-in for `pnpm exec playwright test --list`: `matches` maps an app folder to its matching test count. Like
 * Playwright, it exits 1 ("No tests found") on a filter that matches nothing, unless --pass-with-no-tests is given.
 */
function fakePlaywright(matches) {
  return (_cmd, args, { cwd }) => {
    const n = matches[cwd.split('/').at(-1)];
    if (n === 0 && !args.includes('--pass-with-no-tests')) {
      throw Object.assign(new Error('Command failed: playwright test --list'), { status: 1 });
    }
    return `Listing tests:\nTotal: ${n} tests in ${n} files\n`;
  };
}

const counts = (matches) =>
  filterCounts(
    { root: '/repo/', filter: 'some-spec', skip: 'x', repeat: 1 },
    fakePlaywright(matches),
  );

test('a filter matching only workspace specs counts the portal as 0 and passes', () => {
  const c = counts({ workspace: 4, portal: 0 });
  assert.deepEqual([c.wsTotal, c.portalTotal, c.verdict.ok], [4, 0, true]);
});

test('a filter matching only portal specs counts the workspace as 0 and passes', () => {
  const c = counts({ workspace: 0, portal: 2 });
  assert.deepEqual([c.wsTotal, c.portalTotal, c.verdict.ok], [0, 2, true]);
});

test('a filter matching no test in either app fails instead of throwing', () => {
  const c = counts({ workspace: 0, portal: 0 });
  assert.deepEqual([c.wsTotal, c.portalTotal, c.verdict.ok], [0, 0, false]);
});

test('a filter matching tests in both apps passes', () => {
  const c = counts({ workspace: 3, portal: 1 });
  assert.deepEqual([c.wsTotal, c.portalTotal, c.verdict.ok], [3, 1, true]);
});

test('no filter never fails here', () => {
  assert.equal(decide({ filter: '  ', wsTotal: 0, portalTotal: 0 }).ok, true);
});

test('the qa workflow runs the check with the filter before the Playwright steps', () => {
  const text = readFileSync(new URL('../.github/workflows/qa.yml', import.meta.url), 'utf8');
  const check = text.indexOf('node .github/qa/spec-counts.mjs');
  assert.ok(check > 0);
  assert.ok(check < text.indexOf('- name: Playwright (workspace, dev project)'));
});

test('skipPattern adds the quarantine only when it has content', () => {
  assert.equal(skipPattern(''), 'persona sign-in and sign-out|qa fixtures: ');
  assert.equal(skipPattern('\n'), 'persona sign-in and sign-out|qa fixtures: ');
  assert.equal(skipPattern('a|b\n'), 'persona sign-in and sign-out|qa fixtures: |a|b');
});

test('parseSpecFiles reads the files out of a --list output', () => {
  const out = [
    'Listing tests:',
    '  [dev] › exit.spec.ts:12:5 › exit › a',
    '  [dev] › p4/orders.spec.ts:30:7 › orders › b',
    '  [dev] › p4/orders.spec.ts:44:7 › orders › c',
    'Total: 3 tests in 2 files',
  ].join('\n');
  assert.deepEqual([...parseSpecFiles(out)].sort(), ['exit.spec.ts', 'p4/orders.spec.ts']);
});

test('checkLists fails on a spec in no list, a spec in both, and a list entry that is not a spec', () => {
  const specFiles = new Set(['a.spec.ts', 'p4/b.spec.ts', 'p4/c.spec.ts']);
  assert.equal(
    checkLists({
      specFiles,
      lists: { x: ['e2e/a.spec.ts', ''], y: ['e2e/p4/b.spec.ts', 'e2e/p4/c.spec.ts'] },
    }).ok,
    true,
  );
  const missing = checkLists({
    specFiles,
    lists: { x: ['e2e/a.spec.ts'], y: ['e2e/p4/b.spec.ts'] },
  });
  assert.deepEqual(missing.problems, ['p4/c.spec.ts is in no shard list']);
  const twice = checkLists({
    specFiles,
    lists: {
      x: ['e2e/a.spec.ts', 'e2e/p4/b.spec.ts'],
      y: ['e2e/p4/b.spec.ts', 'e2e/p4/c.spec.ts'],
    },
  });
  assert.deepEqual(twice.problems, ['p4/b.spec.ts is listed twice (x and y)']);
  const stale = checkLists({
    specFiles,
    lists: {
      x: ['e2e/a.spec.ts', 'e2e/gone.spec.ts'],
      y: ['e2e/p4/b.spec.ts', 'e2e/p4/c.spec.ts'],
    },
  });
  assert.deepEqual(stale.problems, ['gone.spec.ts (x) is not a spec the run executes']);
});

test('checkLists rejects blank and padded lines, which Playwright would read as match-everything and match-nothing', () => {
  const specFiles = new Set(['a.spec.ts', 'b.spec.ts']);
  const bad = (lines) => checkLists({ specFiles, lists: { x: lines, y: ['e2e/b.spec.ts'] } });
  assert.equal(bad(['e2e/a.spec.ts', '']).ok, true, 'the piece after the final newline is fine');
  assert.equal(bad(['e2e/a.spec.ts ', '']).ok, false, 'trailing space');
  assert.equal(bad(['e2e/a.spec.ts\r', '']).ok, false, 'CRLF');
  assert.equal(bad(['', 'e2e/a.spec.ts', '']).ok, false, 'blank line inside');
  assert.match(bad([' e2e/a.spec.ts']).problems[0], /blank or padded line/);
});

test('timing specs run only when QA_TIMING is exactly 1', () => {
  assert.equal(timingRuns({ QA_TIMING: '1' }), true);
  for (const env of [{ QA_TIMING: '0' }, {}, { QA_TIMING: 'true' }, { QA_TIMING: '' }])
    assert.equal(timingRuns(env), false, JSON.stringify(env));
});

test('withoutTiming drops the timing folder and nothing else', () => {
  assert.deepEqual(
    withoutTiming([
      'timing/memo-approve-1.spec.ts',
      'e2e/timing/record-payment-2.spec.ts',
      'p3/payments.spec.ts',
      'e2e/p2/quote-builder.spec.ts',
      'p3/timing.spec.ts',
      'timing-notes.spec.ts',
    ]),
    [
      'p3/payments.spec.ts',
      'e2e/p2/quote-builder.spec.ts',
      'p3/timing.spec.ts',
      'timing-notes.spec.ts',
    ],
  );
  assert.deepEqual(withoutTiming(new Set(['timing/a.spec.ts', 'b.spec.ts'])), ['b.spec.ts']);
});

test('the committed shard lists cover every dev-project spec file exactly once (offline, by the file system)', () => {
  const e2e = new URL('../apps/workspace/e2e/', import.meta.url);
  const all = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(new URL(dir, e2e), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${dir}${entry.name}/`, `${prefix}${entry.name}/`);
      else if (entry.name.endsWith('.spec.ts')) all.push(`${prefix}${entry.name}`);
    }
  };
  walk('', '');
  // Other Playwright projects (ui, prod), and the qa-fixtures specs that the workflow runs in their own step.
  const dev = all.filter(
    (f) =>
      !f.startsWith('ui-harness/') &&
      !['prod-no-switcher.spec.ts', 'lcp.spec.ts'].includes(f) &&
      !/^(p4\/qa-fixtures|p5-01-qa-fixtures)/.test(f),
  );
  const seconds = readSpecSeconds(fileURLToPath(new URL('../', import.meta.url)));
  for (const count of Array.from({ length: 14 }, (_, i) => i + 1)) {
    const buckets = partition(seconds, count);
    assert.ok(buckets.every(({ files }) => files.length));
    const lists = Object.fromEntries(buckets.map(({ files }, i) => [i, files]));
    assert.deepEqual(checkLists({ specFiles: new Set(dev), lists }).problems, []);
    const result = matrix({ include: [{ ws: true, portal: true, mode: 'specs' }] }, count);
    assert.equal(result.include.length, count);
    assert.equal(result.include.filter((job) => job.portal).length, 1);
  }
});

test('the other-browser smoke runs only when QA_SMOKE is exactly 1', () => {
  assert.equal(smokeRuns({ QA_SMOKE: '1' }), true);
  for (const env of [{ QA_SMOKE: '0' }, {}, { QA_SMOKE: 'true' }, { QA_SMOKE: '' }])
    assert.equal(smokeRuns(env), false, JSON.stringify(env));
});

test('the matrix adds the firefox and webkit smoke jobs only when asked and only with workspace specs', () => {
  const workspace = {
    include: [{ ws: true, portal: true, mode: 'specs' }],
  };
  const withoutSmoke = matrix(workspace, 3);
  assert.equal(withoutSmoke.include.length, 3);
  assert.ok(withoutSmoke.include.every((job) => job.mode !== 'smoke'));

  const withSmoke = matrix(workspace, 3, { smoke: true });
  assert.equal(withSmoke.include.length, 5);
  assert.deepEqual(withSmoke.include.slice(-2), [SMOKE_JOBS[0], SMOKE_JOBS[1]]);
  assert.deepEqual(withSmoke.include.slice(0, 3), withoutSmoke.include);
  assert.notStrictEqual(withSmoke.include[3], SMOKE_JOBS[0]);
  assert.notStrictEqual(withSmoke.include[4], SMOKE_JOBS[1]);

  const quarantined = {
    include: [
      { ws: true, portal: true, mode: 'specs' },
      { ws: true, portal: false, mode: 'quarantined' },
    ],
  };
  const ordered = matrix(quarantined, 2, { smoke: true }).include;
  assert.deepEqual(
    ordered.map((job) => job.mode),
    ['specs', 'specs', 'quarantined', 'smoke', 'smoke'],
  );
  assert.deepEqual(ordered.slice(-2), [SMOKE_JOBS[0], SMOKE_JOBS[1]]);

  const portalOnly = { include: [{ ws: false, portal: true, mode: 'specs' }] };
  assert.deepEqual(matrix(portalOnly, 3, { smoke: true }), portalOnly);
});

test('with the timing specs left out, every shard count has no empty list and each remaining spec once (offline, by the file system)', () => {
  const e2e = new URL('../apps/workspace/e2e/', import.meta.url);
  const all = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(new URL(dir, e2e), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${dir}${entry.name}/`, `${prefix}${entry.name}/`);
      else if (entry.name.endsWith('.spec.ts')) all.push(`${prefix}${entry.name}`);
    }
  };
  walk('', '');
  const dev = all.filter(
    (f) =>
      !f.startsWith('ui-harness/') &&
      !['prod-no-switcher.spec.ts', 'lcp.spec.ts'].includes(f) &&
      !/^(p4\/qa-fixtures|p5-01-qa-fixtures)/.test(f),
  );
  const seconds = readSpecSeconds(fileURLToPath(new URL('../', import.meta.url)));
  const kept = withoutTiming(dev);
  assert.ok(kept.length < dev.length);
  for (const count of Array.from({ length: 14 }, (_, i) => i + 1)) {
    const buckets = partition(
      seconds,
      count,
      kept.map((f) => 'e2e/' + f),
    );
    assert.ok(buckets.every(({ files }) => files.length));
    const lists = Object.fromEntries(buckets.map(({ files }, i) => [i, files]));
    assert.deepEqual(checkLists({ specFiles: new Set(kept), lists }).problems, []);
  }
});

test('the workspace spec listing applies the timing rule', () => {
  const source = readFileSync(new URL('../.github/qa/spec-counts.mjs', import.meta.url), 'utf8');
  const listing = source.slice(
    source.indexOf('export function listedWorkspaceSpecs'),
    source.indexOf('function checkShardLists'),
  );
  assert.match(listing, /timingRuns\(\)/);
  assert.match(listing, /withoutTiming\(/);
  assert.doesNotMatch(listing, /return parseSpecFiles\(out\);/);
});

test('an unmeasured workspace spec enters the lightest shard', () => {
  const buckets = partition({ 'slow.spec.ts': 200 }, 2, ['slow.spec.ts', 'new.spec.ts']);
  assert.deepEqual(
    buckets.map(({ files }) => files),
    [['new.spec.ts'], ['slow.spec.ts']],
  );
});

test('Phase 5 workspace files stay sorted on the portal shard for every shard count', () => {
  const files = ['e2e/p5-b.spec.ts', 'e2e/p5-a.spec.ts'];
  for (let count = 1; count <= 14; count++) {
    const [portal, ...others] = partition({}, count, files);
    assert.deepEqual(portal.files, [...files].sort());
    assert.equal(portal.seconds, 104);
    assert.ok(others.every((bucket) => !bucket.files.length));
  }
});

function specSecondsRoot(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'qa-seconds-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), JSON.stringify(content));
  }
  return root;
}

test('readSpecSeconds joins the old file and every module file', (t) => {
  const root = specSecondsRoot(t, {
    '.github/qa/spec-seconds.json': { 'e2e/a.spec.ts': 5 },
    '.github/qa/spec-seconds/platform.json': { 'e2e/p7/platform/b.spec.ts': 7 },
  });
  assert.deepEqual(readSpecSeconds(root), {
    'e2e/a.spec.ts': 5,
    'e2e/p7/platform/b.spec.ts': 7,
  });
});

test('readSpecSeconds works when the module folder is missing', (t) => {
  const root = specSecondsRoot(t, { '.github/qa/spec-seconds.json': { 'e2e/a.spec.ts': 5 } });
  assert.deepEqual(readSpecSeconds(root), { 'e2e/a.spec.ts': 5 });
});

test('a P7 spec listed in the old file is refused', (t) => {
  const root = specSecondsRoot(t, {
    '.github/qa/spec-seconds.json': { 'e2e/p7/platform/b.spec.ts': 7 },
  });
  assert.throws(
    () => readSpecSeconds(root),
    /belongs in \.github\/qa\/spec-seconds\/platform\.json/,
  );
});

test('a module file may list only its own folder', (t) => {
  const wrongFolder = specSecondsRoot(t, {
    '.github/qa/spec-seconds.json': {},
    '.github/qa/spec-seconds/finance.json': { 'e2e/p7/platform/b.spec.ts': 7 },
  });
  assert.throws(() => readSpecSeconds(wrongFolder), /is not under e2e\/p7\/finance\//);
  const wrongName = specSecondsRoot(t, {
    '.github/qa/spec-seconds.json': {},
    '.github/qa/spec-seconds/Finance.JSON': { 'e2e/p7/finance/b.spec.ts': 7 },
  });
  assert.throws(() => readSpecSeconds(wrongName), /file name must be/);
});

test('a module file needs whole seconds of 1 or more', (t) => {
  for (const value of [0, 1.5, '7']) {
    const root = specSecondsRoot(t, {
      '.github/qa/spec-seconds.json': {},
      '.github/qa/spec-seconds/platform.json': { 'e2e/p7/platform/b.spec.ts': value },
    });
    assert.throws(() => readSpecSeconds(root), /whole number of seconds/, String(value));
  }
});

test('a spec under e2e/p7 is spread over the shards, not pinned to shard 1', () => {
  const buckets = partition({ 'e2e/p7/platform/a.spec.ts': 50, 'e2e/p5-a.spec.ts': 5 }, 2, [
    'e2e/p7/platform/a.spec.ts',
    'e2e/p5-a.spec.ts',
  ]);
  assert.deepEqual(buckets[0].files, ['e2e/p5-a.spec.ts']);
  assert.deepEqual(buckets[1].files, ['e2e/p7/platform/a.spec.ts']);
});
