// Publish the only browser evidence the QA workflow may keep.
//
// A Playwright report is made of free text: test titles, error messages, step titles (a `fill()` of a persona password
// is a step), annotations, attachment names, file paths and sign-in redirect URLs. None of it may leave the runner.
//
// The module is a Playwright reporter (the default export) plus a collector CLI:
//   reporter:  record allowlisted categories into <repo>/.dev/qa-report-inputs/<uuid>.json
//   collector: node .github/qa/qa-report-evidence.mjs --lane <lane> --out <dir>
//              rebuild every record from the allowlist and write summary.json + summary.md only.
//
// Recording happens at the Playwright boundary, so the HTML report, `test-results/` attachments and the seeded persona
// list are never read. Each invocation writes a unique file: repeated passes and reruns stay separate.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RECORD_FORMAT = 'qa-report-evidence/1';
/** Where the reporter writes and the collector reads. Fixed: the collector accepts no caller-supplied input path. */
const INPUT_FOLDER = ['.dev', 'qa-report-inputs'];

/** The QA workflow's lane names; anything else is published as `unknown` instead of being echoed. */
const LANE_PATTERN = /^(?:fixtures|specs-[1-9][0-9]*|quarantined--|smoke-firefox|smoke-webkit)$/;
const RUN_STATUSES = ['passed', 'failed', 'timedout', 'interrupted'];
const OUTCOMES = ['expected', 'unexpected', 'flaky', 'skipped', 'missing'];
const RESULT_STATUSES = ['passed', 'failed', 'timedOut', 'skipped', 'interrupted', 'missing'];
const ERROR_CATEGORIES = [
  'none',
  'assertion',
  'timeout',
  'navigation',
  'browser',
  'infrastructure-error',
  'unknown',
];

function finiteDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration >= 0 ? duration : 0;
}

/** Map an error to one allowlisted category. The message is inspected, never published. */
function errorCategory(result) {
  if (!result) return 'none';
  // A timed-out result may carry no error object; its status alone is the category.
  if (result.status === 'timedOut') return 'timeout';
  const error = result.error ?? result.errors?.[0];
  // A failed result with no error detail is still a failure, never a clean `none`.
  if (!error) return result.status === 'failed' ? 'unknown' : 'none';
  const message = `${error.message ?? ''}`;
  if (/timeout|timed out/i.test(message)) return 'timeout';
  if (/Target closed|browser has been closed|browser closed|crash|Protocol error/i.test(message)) {
    return 'browser';
  }
  if (
    /net::ERR_|ECONNREFUSED|ENOTFOUND|socket hang up|fetch failed|Navigation|page\.goto/i.test(
      message,
    )
  ) {
    return 'navigation';
  }
  if (/expect\(|Expected|Received|toBe|toEqual|toHave|assert/i.test(message)) return 'assertion';
  return 'unknown';
}

/** One opaque id per test case: the Playwright id plus its repeat index, hashed. Neither input is published. */
function opaqueId(test) {
  const repeat = Number.isInteger(test.repeatEachIndex) ? test.repeatEachIndex : 0;
  return createHash('sha256')
    .update(String(test.id))
    .update('\u0000')
    .update(String(repeat))
    .digest('hex')
    .slice(0, 16);
}

function recordTest(test) {
  const results = Array.isArray(test.results) ? test.results : [];
  let reported;
  try {
    reported = test.outcome();
  } catch {
    reported = undefined;
  }
  // A listing run (`playwright test --list`) has no results: that is missing evidence, not a skipped pass.
  const outcome =
    results.length === 0 ? 'missing' : OUTCOMES.includes(reported) ? reported : 'unexpected';
  const last = results[results.length - 1];
  const status = RESULT_STATUSES.includes(last?.status) ? last.status : 'missing';
  const failedResult =
    outcome === 'unexpected' || outcome === 'flaky'
      ? [...results]
          .reverse()
          .find((result) => ['failed', 'timedOut', 'interrupted'].includes(result.status))
      : undefined;
  return {
    id: opaqueId(test),
    outcome,
    status,
    durationMs: results.reduce((total, result) => total + finiteDuration(result.duration), 0),
    retries: Math.max(0, results.length - 1),
    // A statusless unexpected outcome still counts as a failure; its category is the allowlisted `unknown`.
    errorCategory:
      outcome === 'unexpected' || outcome === 'flaky'
        ? failedResult
          ? errorCategory(failedResult)
          : 'unknown'
        : 'none',
    withheldAttachments: results.reduce(
      (total, result) =>
        total + (Array.isArray(result.attachments) ? result.attachments.length : 0),
      0,
    ),
  };
}

/** Playwright reporter: records only allowlisted categories, opaque ids and durations. */
export default class QaReportEvidence {
  constructor(options = {}) {
    this.outputDir =
      typeof options.outputDir === 'string' && options.outputDir.length > 0
        ? options.outputDir
        : null;
    this.suite = null;
    this.infrastructureErrors = 0;
  }

  onBegin(config, suite) {
    this.suite = suite;
  }

  onError() {
    this.infrastructureErrors += 1;
  }

  onEnd(result) {
    if (!this.outputDir) return;
    const tests = (this.suite?.allTests?.() ?? []).map(recordTest);
    const record = {
      format: RECORD_FORMAT,
      status: RUN_STATUSES.includes(result?.status) ? result.status : 'failed',
      durationMs: finiteDuration(result?.duration),
      infrastructureErrors: this.infrastructureErrors,
      tests,
    };
    mkdirSync(this.outputDir, { recursive: true });
    writeFileSync(path.join(this.outputDir, `${randomUUID()}.json`), JSON.stringify(record));
    // Own stdio explicitly so Playwright does not add its line/dot reporter, which prints titles and errors.
    console.log(
      `QA evidence: recorded ${tests.length} test(s), ${this.infrastructureErrors} infrastructure error(s).`,
    );
  }

  printsToStdio() {
    return true;
  }
}

class InvalidInput extends Error {}

function invalid() {
  throw new InvalidInput('invalid QA evidence input');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function literal(value, allowed) {
  return typeof value === 'string' && allowed.includes(value) ? value : invalid();
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}

function duration(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid();
  return value;
}

function opaque(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{16}$/.test(value)) invalid();
  return value;
}

/** Rebuild one test record from the allowlist: extra fields are dropped, never spread into the output. */
function sanitizeTest(raw) {
  if (!isObject(raw)) invalid();
  return {
    id: opaque(raw.id),
    outcome: literal(raw.outcome, OUTCOMES),
    status: literal(raw.status, RESULT_STATUSES),
    durationMs: duration(raw.durationMs),
    retries: count(raw.retries),
    errorCategory: literal(raw.errorCategory, ERROR_CATEGORIES),
    withheldAttachments: count(raw.withheldAttachments),
  };
}

function sanitizeRun(raw) {
  if (!isObject(raw) || raw.format !== RECORD_FORMAT) invalid();
  if (!Array.isArray(raw.tests)) invalid();
  return {
    status: literal(raw.status, RUN_STATUSES),
    durationMs: duration(raw.durationMs),
    infrastructureErrors: count(raw.infrastructureErrors),
    tests: raw.tests.map(sanitizeTest),
  };
}

function readRuns(inputDir) {
  if (!existsSync(inputDir)) return [];
  const names = readdirSync(inputDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();
  return names.map((name) => {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(path.join(inputDir, name), 'utf8'));
    } catch {
      invalid();
    }
    return sanitizeRun(parsed);
  });
}

function emptyCounts() {
  return {
    tests: 0,
    passed: 0,
    failed: 0,
    flaky: 0,
    skipped: 0,
    missingResults: 0,
    retries: 0,
    infrastructureErrors: 0,
    withheldAttachments: 0,
  };
}

function emptyCategories() {
  return Object.fromEntries(ERROR_CATEGORIES.map((category) => [category, 0]));
}

function tally(tests) {
  const counts = emptyCounts();
  const errorCategories = emptyCategories();
  for (const entry of tests) {
    counts.tests += 1;
    if (entry.outcome === 'expected') counts.passed += 1;
    else if (entry.outcome === 'unexpected') counts.failed += 1;
    else if (entry.outcome === 'flaky') counts.flaky += 1;
    else if (entry.outcome === 'skipped') counts.skipped += 1;
    else counts.missingResults += 1;
    counts.retries += entry.retries;
    counts.withheldAttachments += entry.withheldAttachments;
    errorCategories[entry.errorCategory] += 1;
  }
  return { counts, errorCategories };
}

function buildSummary(runs, lane) {
  if (runs.length === 0) return { lane, evidence: 'missing', counts: null, runs: [] };
  const counts = { runs: runs.length, ...emptyCounts() };
  const errorCategories = emptyCategories();
  const published = runs.map((run) => {
    const { counts: runCounts, errorCategories: runCategories } = tally(run.tests);
    runCounts.infrastructureErrors = run.infrastructureErrors;
    runCategories['infrastructure-error'] += run.infrastructureErrors;
    counts.tests += runCounts.tests;
    counts.passed += runCounts.passed;
    counts.failed += runCounts.failed;
    counts.flaky += runCounts.flaky;
    counts.skipped += runCounts.skipped;
    counts.missingResults += runCounts.missingResults;
    counts.retries += runCounts.retries;
    counts.infrastructureErrors += runCounts.infrastructureErrors;
    counts.withheldAttachments += runCounts.withheldAttachments;
    for (const category of ERROR_CATEGORIES) errorCategories[category] += runCategories[category];
    return {
      status: run.status,
      durationMs: run.durationMs,
      counts: runCounts,
      errorCategories: runCategories,
      tests: run.tests,
    };
  });
  return { lane, evidence: 'present', counts, errorCategories, runs: published };
}

function markdown(summary) {
  const lines = [`# QA browser evidence (${summary.lane})`, ''];
  if (summary.evidence === 'missing') {
    lines.push(
      'Evidence: **MISSING**. No Playwright reporter input was found for this lane. This is not a claim that zero',
      'tests ran and no result may be read from it.',
      '',
    );
    return lines.join('\n');
  }
  lines.push(
    'Evidence: **present**. Only counts, opaque test identifiers, allowlisted categories and durations are published.',
    'Titles, errors, paths, steps, annotations, attachment contents and sign-in redirects are never published.',
    '',
    '| Run | Status | Run duration (ms) | Tests | Passed | Failed | Flaky | Skipped | Missing results | Retries |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  );
  summary.runs.forEach((run, index) => {
    lines.push(
      `| ${index + 1} | ${run.status} | ${run.durationMs} | ${run.counts.tests} | ${run.counts.passed} | ${run.counts.failed} | ${run.counts.flaky} | ${run.counts.skipped} | ${run.counts.missingResults} | ${run.counts.retries} |`,
    );
  });
  lines.push(
    '',
    `**Totals:** ${summary.counts.runs} run(s), ${summary.counts.tests} test(s): ${summary.counts.passed} passed, ${summary.counts.failed} failed, ${summary.counts.flaky} flaky, ${summary.counts.skipped} skipped, ${summary.counts.missingResults} without results, ${summary.counts.retries} retr${summary.counts.retries === 1 ? 'y' : 'ies'}.`,
    '',
    `Infrastructure errors: ${summary.counts.infrastructureErrors}. Withheld attachments: ${summary.counts.withheldAttachments}.`,
    '',
    '## Error categories',
    '',
    '| Category | Count |',
    '|---|---:|',
  );
  for (const category of ERROR_CATEGORIES)
    lines.push(`| ${category} | ${summary.errorCategories[category]} |`);
  lines.push('');
  return lines.join('\n');
}

/**
 * Read the reporter's fixed input folder and publish summary.json + summary.md. Nothing else is written.
 *
 * The destination is claimed exclusively and never reused: an existing path (including a symlink or a directory
 * with unrelated files) is refused, not removed. Input is validated before the destination is touched, so a
 * malformed input can never delete a caller's files, and only a directory this invocation created is cleaned up.
 */
export function collectEvidence({ root, lane, outDir }) {
  const laneLabel = typeof lane === 'string' && LANE_PATTERN.test(lane) ? lane : 'unknown';
  const runs = readRuns(path.join(root, ...INPUT_FOLDER));
  const summary = buildSummary(runs, laneLabel);
  // Non-recursive mkdir is atomic and fails with EEXIST when the path exists: no caller-selected folder is removed.
  mkdirSync(outDir);
  try {
    writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
    writeFileSync(path.join(outDir, 'summary.md'), markdown(summary));
  } catch (error) {
    // Remove only what this invocation created; a cleanup failure must not replace the publish error.
    try {
      rmSync(outDir, { recursive: true, force: true });
    } catch {
      // Swallow a cleanup failure so the caller still sees why publishing failed.
    }
    throw error;
  }
  return summary;
}

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(argument('root', process.cwd()));
  const outDir = path.resolve(
    argument('out', path.join(process.env.RUNNER_TEMP ?? '/tmp', 'qa-evidence')),
  );
  try {
    const summary = collectEvidence({ root, lane: argument('lane', 'unknown'), outDir });
    if (summary.evidence === 'missing') {
      console.log(
        `QA evidence: no reporter input found for lane ${summary.lane}; the summary records missing evidence.`,
      );
    } else {
      console.log(
        `QA evidence: ${summary.counts.runs} run(s), ${summary.counts.tests} test(s), ${summary.counts.failed} failed, ${summary.counts.skipped} skipped, ${summary.counts.infrastructureErrors} infrastructure error(s).`,
      );
    }
  } catch (error) {
    // Nothing to remove here: the collector cleans up only a directory it created, and invalid input is rejected
    // before it creates one. A cleanup or publish failure is reported with this fixed message only.
    console.log(
      error instanceof InvalidInput
        ? '::error::QA evidence input is invalid.'
        : '::error::QA evidence could not be published.',
    );
    process.exitCode = 1;
  }
}
