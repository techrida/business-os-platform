// Run: node --test tools/qa-spec-counts.test.mjs
// A mistyped spec filter makes both Playwright steps pass with no tests (--pass-with-no-tests). The check must fail then.
import assert from 'node:assert/strict';
import {
  partition,
  matrix,
  readSpecSeconds,
  smokeMatrix,
  smokeRuns,
  SMOKE_JOBS,
} from './qa-shards.mjs';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkLists,
  decide,
  filterCounts,
  listedWorkspaceSpecs,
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

// The installed CLI (`cli.js`) from the workspace package. execFileSync cannot start the extensionless
// `.bin/playwright` shell shim on Windows, and pnpm's `exec` wrapper can install dependencies in a shared checkout.
const playwrightCli = createRequire(
  new URL('../apps/workspace/package.json', import.meta.url),
).resolve('@playwright/test/cli');
const evidenceReporter = fileURLToPath(
  new URL('../.github/qa/qa-report-evidence.mjs', import.meta.url),
);
const workspaceDir = fileURLToPath(new URL('../apps/workspace/', import.meta.url));

/** A synthetic Playwright project under apps/workspace, so its spec files and config resolve `@playwright/test`. */
function listingFixture(t) {
  // A space in the path: the workflow checkout path may hold one too.
  const dir = mkdtempSync(join(workspaceDir, 'qa list fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spec =
    "import { test, expect } from '@playwright/test';\ntest('one', () => { expect(1).toBe(1); });\n";
  for (const file of [
    'e2e/sample.spec.ts',
    'e2e/timing/slow.spec.ts',
    'portal-e2e/other.spec.ts',
  ]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), spec);
  }
  const evidenceDir = join(dir, '.dev/qa-report-inputs');
  const config = (name, testDir) => {
    const file = join(dir, name);
    writeFileSync(
      file,
      [
        "import { defineConfig } from '@playwright/test';",
        'export default defineConfig({',
        `  testDir: ${JSON.stringify(testDir)},`,
        '  reporter:',
        "    process.env.BOS_E2E_RECORD === '1'",
        `      ? [[${JSON.stringify(evidenceReporter)}, { outputDir: ${JSON.stringify(evidenceDir)} }]]`,
        "      : [['list']],",
        "  projects: [{ name: 'dev' }, { name: 'p7' }, { name: 'phone' }, { name: 'tablet' }],",
        '});',
        '',
      ].join('\n'),
    );
    return file;
  };
  return {
    dir,
    evidenceDir,
    config: config('workspace.config.mjs', join(dir, 'e2e')),
    portalConfig: config('portal.config.mjs', join(dir, 'portal-e2e')),
  };
}

/** The `<root>apps/<app>` folders a caller passes as the Playwright cwd. */
function listingRoot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qa listing root-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.github/qa'), { recursive: true });
  writeFileSync(join(dir, '.github/qa/quarantine.txt'), '');
  mkdirSync(join(dir, 'apps/workspace'), { recursive: true });
  mkdirSync(join(dir, 'apps/portal'), { recursive: true });
  return `${dir}/`;
}

function recordMode(t) {
  const previous = process.env.BOS_E2E_RECORD;
  process.env.BOS_E2E_RECORD = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.BOS_E2E_RECORD;
    else process.env.BOS_E2E_RECORD = previous;
  });
}

/** Runs the resolved Playwright CLI under node, on the synthetic config for the app the cwd names. */
function installedPlaywrightRun(fixture) {
  return (cmd, args, options) => {
    assert.equal(cmd, 'pnpm');
    assert.deepEqual(args.slice(0, 3), ['exec', 'playwright', 'test']);
    const config =
      options.cwd.split('/').at(-1) === 'portal' ? fixture.portalConfig : fixture.config;
    return execFileSync(
      process.execPath,
      [playwrightCli, ...args.slice(2), `--config=${config}`],
      options,
    );
  };
}

test('a record-mode listing counts tests through the list reporter and writes no evidence', (t) => {
  const fixture = listingFixture(t);
  recordMode(t);
  const c = filterCounts(
    { root: listingRoot(t), filter: 'sample', skip: 'not-this', repeat: 1, shard: '1/1' },
    installedPlaywrightRun(fixture),
  );
  assert.deepEqual([c.wsTotal, c.inShard, c.portalTotal, c.verdict.ok], [4, 4, 0, true]);
  assert.equal(existsSync(fixture.evidenceDir), false, 'a listing must not record evidence');
});

test('the record-mode workspace listing reads real files and keeps the timing rule', (t) => {
  const fixture = listingFixture(t);
  const root = listingRoot(t);
  recordMode(t);
  const run = installedPlaywrightRun(fixture);
  const previous = process.env.QA_TIMING;
  delete process.env.QA_TIMING;
  t.after(() => {
    if (previous === undefined) delete process.env.QA_TIMING;
    else process.env.QA_TIMING = previous;
  });
  assert.deepEqual([...listedWorkspaceSpecs(root, run)].sort(), ['sample.spec.ts']);
  process.env.QA_TIMING = '1';
  assert.deepEqual([...listedWorkspaceSpecs(root, run)].sort(), [
    'sample.spec.ts',
    'timing/slow.spec.ts',
  ]);
  assert.equal(existsSync(fixture.evidenceDir), false, 'a listing must not record evidence');
});

test('a failed or malformed listing reports one fixed category and never the child output', (t) => {
  const marker = 'listing-output-marker-4c9d';
  const run = () => {
    throw Object.assign(new Error(`Command failed: ${marker}\n${marker}`), {
      status: 3,
      stdout: marker,
      stderr: marker,
    });
  };
  const missing = { message: 'playwright --list failed (exit 3)' };
  assert.throws(
    () => filterCounts({ root: '/repo/', filter: 'x', skip: '', repeat: 1 }, run),
    missing,
  );
  assert.throws(() => listedWorkspaceSpecs(listingRoot(t), run), missing);
  // A successful exit with a list but no "Total:" line: a spec path parses, yet the count is unknown.
  const malformed = () => `Listing tests:\n  ${marker}.spec.ts:1:1 › ${marker}\n`;
  const noCount = { message: 'playwright --list failed (no test count)' };
  assert.throws(
    () => filterCounts({ root: '/repo/', filter: 'x', skip: '', repeat: 1 }, malformed),
    noCount,
  );
  assert.throws(() => listedWorkspaceSpecs(listingRoot(t), malformed), noCount);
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
  // Windows --list prints backslashes. The old class stopped at `\`, so `timing\slow.spec.ts` became `slow.spec.ts`
  // and the timing rule kept it. Normalized separators keep the folder.
  const windows = ['  [dev] › timing\\slow.spec.ts:8:1 › one', 'Total: 1 test in 1 file'].join(
    '\n',
  );
  assert.deepEqual([...parseSpecFiles(windows)], ['timing/slow.spec.ts']);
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
  // Discovery includes new specs before their first measurement. A timing for a removed spec is stale.
  const files = dev.map((f) => 'e2e/' + f);
  assert.deepEqual(
    Object.keys(seconds).filter((file) => !files.includes(file)),
    [],
  );
  for (const count of Array.from({ length: 14 }, (_, i) => i + 1)) {
    const buckets = partition(seconds, count, files);
    assert.ok(buckets.every(({ files }) => files.length));
    const lists = Object.fromEntries(buckets.map(({ files }, i) => [i, files]));
    assert.deepEqual(checkLists({ specFiles: new Set(dev), lists }).problems, []);
    const result = matrix({ include: [{ ws: true, portal: true, mode: 'specs' }] }, count);
    assert.equal(result.include.length, count);
    assert.equal(result.include.filter((job) => job.portal).length, 1);
  }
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

test('the other-browser smoke runs only when QA_SMOKE is exactly 1', () => {
  assert.equal(smokeRuns({ QA_SMOKE: '1' }), true);
  for (const env of [{ QA_SMOKE: '0' }, {}, { QA_SMOKE: 'true' }, { QA_SMOKE: '' }])
    assert.equal(smokeRuns(env), false, JSON.stringify(env));
});

test('the blocking matrix never adds smoke jobs; the smoke matrix is chosen only when asked and only with workspace specs', () => {
  const selected = { include: [{ ws: true, portal: true, mode: 'specs' }] };
  const regular = matrix(selected, 3);
  assert.equal(regular.include.length, 3);
  assert.ok(regular.include.every((job) => job.mode !== 'smoke'));
  assert.equal(smokeMatrix(selected, { smoke: false }), null);
  assert.equal(smokeMatrix(selected), null);
  const smoke = smokeMatrix(selected, { smoke: true });
  assert.deepEqual(smoke.include, SMOKE_JOBS);
  for (const [i, job] of SMOKE_JOBS.entries()) assert.notStrictEqual(smoke.include[i], job);
  const quarantined = { mode: 'quarantined', id: 'q', ws: true, portal: false };
  assert.deepEqual(matrix({ include: [...selected.include, quarantined] }, 3).include, [
    ...regular.include,
    quarantined,
  ]);
  const portalOnly = { include: [{ ws: false, portal: true, mode: 'specs' }] };
  assert.strictEqual(matrix(portalOnly, 3), portalOnly);
  assert.equal(smokeMatrix(portalOnly, { smoke: true }), null);
  assert.equal(
    smokeMatrix({ include: [{ ws: true, mode: 'quarantined' }] }, { smoke: true }),
    null,
  );
});

/** Runs the real `--matrix` CLI in a synthetic checkout: its outputs are what the workflow reads. */
function matrixCli(t, { selected, smoke = false, shards = 3 }) {
  const root = mkdtempSync(join(tmpdir(), 'qa-matrix-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.github/qa'), { recursive: true });
  writeFileSync(join(root, '.github/qa/spec-seconds.json'), '{}');
  const outputFile = join(root, 'github-output');
  const stdout = execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./qa-shards.mjs', import.meta.url)), '--matrix'],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        QA_SHARDS: String(shards),
        SELECTED: JSON.stringify(selected),
        QA_SMOKE: smoke ? '1' : '0',
        GITHUB_OUTPUT: outputFile,
      },
    },
  );
  const outputs = Object.fromEntries(
    readFileSync(outputFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
  return {
    stdout,
    smoke: outputs.smoke,
    matrix: JSON.parse(outputs.matrix),
    smokeMatrix: JSON.parse(outputs['smoke-matrix']),
  };
}

test('the matrix CLI writes the blocking matrix without smoke and a separate smoke matrix', (t) => {
  const selected = {
    include: [
      { ws: true, portal: true, mode: 'specs' },
      { mode: 'quarantined', id: 'q', ws: true, portal: false },
    ],
  };
  const off = matrixCli(t, { selected });
  assert.equal(off.smoke, 'false');
  assert.match(off.stdout, /Other-browser smoke: not on this run/);
  assert.equal(off.matrix.include.filter((job) => job.mode === 'smoke').length, 0);
  assert.equal(off.matrix.include.at(-1).mode, 'quarantined');
  assert.deepEqual(off.smokeMatrix, { include: [] });

  const on = matrixCli(t, { selected, smoke: true });
  assert.equal(on.smoke, 'true');
  assert.match(on.stdout, /Other-browser smoke: firefox and webkit jobs added/);
  assert.equal(on.matrix.include.filter((job) => job.mode === 'smoke').length, 0);
  assert.deepEqual(
    on.matrix.include.slice(0, 3).map((job) => job.mode),
    ['specs', 'specs', 'specs'],
  );
  assert.equal(on.matrix.include.at(-1).mode, 'quarantined');
  assert.deepEqual(on.smokeMatrix.include, SMOKE_JOBS);
});

test('the matrix CLI asks for no smoke on a portal-only selection', (t) => {
  const portalOnly = { include: [{ ws: false, portal: true, mode: 'specs' }] };
  const result = matrixCli(t, { selected: portalOnly, smoke: true });
  assert.equal(result.smoke, 'false');
  assert.deepEqual(result.matrix, portalOnly);
  assert.deepEqual(result.smokeMatrix, { include: [] });
  assert.match(result.stdout, /no workspace specs/);
});
