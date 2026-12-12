// Build the only browser evidence the QA workflow publishes. The Playwright HTML report embeds the whole run as a ZIP
// (including every step title, so a `fill()` of a persona password appears in plain text inside it), and the raw
// `test-results/` folders hold attachments. A literal grep cannot see into either one, so this module never publishes
// them: it reads the local report, keeps an explicitly safe summary (counts, failed test names, error messages) and, for
// a non-fixture lane only, the PNG screenshots the report lists for non-auth tests. Everything else is withheld, and
// any seeded persona credential that reaches the bundle fails the job instead of being uploaded.
//
// Run by .github/actions/qa-reports: node .github/qa/qa-report-evidence.mjs --lane <name> --out <dir>
//
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
export const SEEDED_CREDENTIAL_FILE =
  /(?:^|\/)(?:personas\.spec\.ts|qa-fixtures[^/]*\.spec\.ts|p5-01-qa-fixtures\.spec\.ts)$/i;
export const AUTH_TEST_TITLE =
  /\b(?:(?:sign|log)(?:s|ged|ging|ed|ing)?[\s-]?(?:in|out)|personas?|qa[\s-]fixtures?|fixture stage|authentication)\b/i;

/** The report locations a QA job can write. A success and a sign-in stage write different folders. */
export const REPORT_FOLDERS = [
  'apps/workspace/playwright-report',
  'apps/workspace/playwright-report-signin',
  'apps/portal/playwright-report',
];

/** Every HTML report under a report folder, including the per-pass Phase 5 folders. */
export function reportIndexes(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name === 'index.html') found.push(full);
    }
  };
  visit(dir);
  return found.sort();
}

/** Read a ZIP in memory (stored and deflated entries; Playwright reports never use ZIP64). */
export function readZip(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('the report ZIP has no end-of-central-directory record');
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let cursor = centralOffset;
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50)
      throw new Error('the report ZIP has a malformed central directory');
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50)
      throw new Error('the report ZIP has a malformed local header');
    const dataStart =
      localOffset +
      30 +
      buffer.readUInt16LE(localOffset + 26) +
      buffer.readUInt16LE(localOffset + 28);
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** The report data Playwright embeds in its HTML report as a base64 ZIP, plus each file's full test results. */
export function extractHtmlReport(html) {
  const match =
    /id="playwrightReportBase64"[^>]*>\s*data:application\/zip;base64,([A-Za-z0-9+/=\s]+?)\s*<\/(?:template|script)>/s.exec(
      html,
    );
  if (!match) throw new Error('the HTML report has no embedded report ZIP');
  const zip = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  const entries = readZip(zip);
  const reportEntry = entries.get('report.json');
  if (!reportEntry) throw new Error('the embedded report ZIP has no report.json');
  const files = new Map();
  for (const [name, data] of entries) {
    if (name === 'report.json' || !name.endsWith('.json') || name.includes('/')) continue;
    try {
      const parsed = JSON.parse(data.toString('utf8'));
      if (parsed?.fileId) files.set(parsed.fileId, parsed);
    } catch {
      // An unrelated JSON entry is not test data; report.json is the source of truth for the test list.
    }
  }
  return { report: JSON.parse(reportEntry.toString('utf8')), files };
}

/** True for a test whose screenshots and failures are never published. */
export function isUnsafeTest(test) {
  const file = test.location?.file ?? test.file ?? '';
  const title = test.title ?? '';
  return SEEDED_CREDENTIAL_FILE.test(file) || AUTH_TEST_TITLE.test(title);
}

/** True when the test visited the sign-in service, even if the test's own name does not say so. */
export function hasAuthSteps(test) {
  const flatten = (steps = []) => steps.flatMap((step) => [step, ...flatten(step.steps)]);
  return (test.results ?? []).some((result) =>
    flatten(result.steps).some((step) => /auth\.localhost|zitadel/i.test(step.title ?? '')),
  );
}

/** The plain text of an error message, without ANSI colour, source snippet or stack. */
export function errorText(error) {
  let text = (error?.message ?? '').replace(ANSI, '').replace(/\r/g, '');
  const snippet = text.search(/^ *\d+ \|/m);
  if (snippet !== -1) text = text.slice(0, snippet);
  const stack = text.search(/^\s+at .+:\d+:\d+/m);
  if (stack !== -1) text = text.slice(0, stack);
  return text
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, 1_500);
}

function testsOf(report, reportFiles) {
  return (report.files ?? []).flatMap((file) => {
    const detailed = reportFiles.get(file.fileId);
    const byId = new Map((detailed?.tests ?? []).map((test) => [test.testId, test]));
    return (file.tests ?? []).map((test) => {
      const result = byId.get(test.testId) ?? test;
      return {
        ...test,
        results: result.results ?? test.results ?? [],
        file: test.location?.file ?? file.fileName ?? '',
      };
    });
  });
}

function countsOf(report) {
  const stats = report.stats ?? {};
  const passed = Number(stats.expected ?? 0);
  const failed = Number(stats.unexpected ?? 0);
  const flaky = Number(stats.flaky ?? 0);
  const skipped = Number(stats.skipped ?? 0);
  return { passed, failed, flaky, skipped, total: passed + failed + flaky + skipped };
}

function slug(text) {
  return (
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'test'
  );
}

function destinationName(run, index, test) {
  return `screenshots/${run}-${index}-${slug(test.title)}.png`;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A report attachment is only copied when it is a PNG the report lists for a safe test, inside the report folder. */
function copyAttachment({ reportDir, attachment, outDir, relativePath }) {
  if (!attachment?.path || !relativePath) return 'withheld';
  const absolute = path.resolve(reportDir, attachment.path);
  const folder = path.resolve(reportDir) + path.sep;
  if (!absolute.startsWith(folder)) return 'withheld';
  if (!existsSync(absolute)) return 'withheld';
  if (attachment.contentType !== 'image/png') return 'withheld';
  const data = readFileSync(absolute);
  if (!data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE))
    throw new Error(`an attachment marked image/png is not a PNG: ${relativePath}`);
  const destination = path.join(outDir, relativePath);
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, data);
  return 'published';
}

function walk(dir) {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return statSync(full).isFile() ? [full] : [];
  });
}

/** Fail if the bundle contains anything but the summary and screened PNG screenshots, or a seeded credential. */
export function assertSafeBundle(outDir, needles) {
  for (const file of walk(outDir)) {
    const relative = path.relative(outDir, file).split(path.sep).join('/');
    const allowed =
      relative === 'summary.json' ||
      relative === 'summary.md' ||
      /^screenshots\/[^/]+\.png$/.test(relative);
    if (!allowed) throw new Error(`the evidence bundle holds an unexpected file: ${relative}`);
    const data = readFileSync(file);
    if (needles.some((needle) => data.includes(Buffer.from(needle))))
      throw new Error(`a seeded credential was found in ${relative}; nothing was published`);
  }
}

/** The seeded persona passwords and TOTP seeds; screening needs them, so a missing list is an error. */
export function loadNeedles(personasFile) {
  if (!existsSync(personasFile))
    throw new Error(`the seeded credential list is missing: ${path.basename(personasFile)}`);
  const list = JSON.parse(readFileSync(personasFile, 'utf8'));
  const needles = [];
  for (const entry of list) {
    for (const key of ['password', 'totpSecret']) {
      const value = entry?.[key];
      if (typeof value === 'string' && value.length >= 8) needles.push(value);
    }
  }
  return [...new Set(needles)];
}

function sumCounts(runs) {
  const counts = { runs: runs.length, passed: 0, failed: 0, flaky: 0, skipped: 0, total: 0 };
  for (const run of runs)
    for (const key of ['passed', 'failed', 'flaky', 'skipped', 'total'])
      counts[key] += run.counts[key];
  return counts;
}

/**
 * Read the local reports and write the safe bundle. Returns the summary. Throws (and publishes nothing) when the
 * bundle would hold a credential, an unexpected file type, or an attachment that is not the PNG it claims to be.
 */
export function buildEvidence({ root, lane, outDir, needlesFile }) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const [workspaceReport, signInReport, portalReport] = REPORT_FOLDERS;
  const folders = lane === 'fixtures' ? [signInReport] : [workspaceReport, portalReport];
  const reportFiles = folders.flatMap((folder) => reportIndexes(path.join(root, folder)));
  const needles =
    reportFiles.length === 0
      ? []
      : loadNeedles(needlesFile ?? path.join(root, '.dev/personas.json'));
  const runs = [];
  const failures = [];
  const screenshots = [];
  const withheld = { authOrFixtureTests: 0, authSteps: 0, attachments: 0, traces: 0 };

  reportFiles.forEach((indexFile, run) => {
    const reportDir = path.dirname(indexFile);
    const { report, files } = extractHtmlReport(readFileSync(indexFile, 'utf8'));
    const source = path.relative(root, indexFile).split(path.sep).join('/');
    const counts = countsOf(report);
    runs.push({ source, counts, durationMs: Number(report.stats?.duration ?? 0) });

    for (const test of testsOf(report, files)) {
      const unsafe = isUnsafeTest(test);
      if (unsafe) withheld.authOrFixtureTests += 1;
      const failed =
        test.outcome === 'unexpected' ||
        (test.results ?? []).some((result) =>
          ['failed', 'timedOut', 'interrupted'].includes(result.status),
        );
      if (failed && !unsafe) {
        const result = (test.results ?? []).find((entry) =>
          ['failed', 'timedOut', 'interrupted'].includes(entry.status),
        );
        failures.push({
          source,
          project: test.projectName || 'default',
          file: test.file,
          title: test.title,
          status: result?.status ?? 'failed',
          durationMs: Number(test.duration ?? 0),
          error: errorText(result?.error ?? result?.errors?.[0]),
        });
      }
      // A fixture job exists to seed sign-ins and documents: its screenshots are never evidence of a product flow.
      if (lane === 'fixtures' || unsafe || hasAuthSteps(test)) {
        if (hasAuthSteps(test) && !unsafe) withheld.authSteps += 1;
        withheld.attachments += (test.results ?? []).reduce(
          (total, result) => total + (result.attachments?.length ?? 0),
          0,
        );
        continue;
      }
      for (const [index, attachment] of (test.results ?? [])
        .flatMap((result) => result.attachments ?? [])
        .entries()) {
        if (/trace/i.test(attachment.name ?? '') || attachment.contentType === 'application/zip') {
          withheld.traces += 1;
          continue;
        }
        const relativePath = destinationName(run, index, test);
        const outcome = copyAttachment({
          reportDir,
          attachment,
          outDir,
          relativePath,
        });
        if (outcome === 'published') screenshots.push({ source, file: relativePath });
        else withheld.attachments += 1;
      }
    }
  });

  const counts = sumCounts(runs);
  const summary = {
    lane,
    generatedAt: new Date().toISOString(),
    policy:
      'Published evidence only: counts, failed test names and error messages, and PNG screenshots of non-auth, non-fixture tests. The Playwright HTML report and raw test-results are never uploaded.',
    counts,
    runs,
    failures,
    screenshots,
    withheld,
  };
  writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(path.join(outDir, 'summary.md'), markdown(summary));
  assertSafeBundle(outDir, needles);
  return summary;
}

function markdown(summary) {
  const lines = [
    `# QA browser evidence (${summary.lane})`,
    '',
    'The Playwright HTML report and raw `test-results` are not published: the report embeds every step title (including',
    'a `fill()` of a persona password) and attachments can hold credentials. This bundle holds only screened evidence.',
    '',
    '| Run | Passed | Failed | Flaky | Skipped | Total |',
    '|---|---:|---:|---:|---:|---:|',
  ];
  if (summary.runs.length === 0)
    lines.push('| _no browser report was produced_ | 0 | 0 | 0 | 0 | 0 |');
  for (const run of summary.runs)
    lines.push(
      `| \`${run.source}\` | ${run.counts.passed} | ${run.counts.failed} | ${run.counts.flaky} | ${run.counts.skipped} | ${run.counts.total} |`,
    );
  lines.push(
    '',
    `**Totals:** ${summary.counts.passed} passed, ${summary.counts.failed} failed, ${summary.counts.flaky} flaky, ${summary.counts.skipped} skipped (${summary.counts.total} tests in ${summary.counts.runs} report(s)).`,
    '',
  );
  if (summary.failures.length > 0) {
    lines.push('## Failures', '');
    for (const failure of summary.failures)
      lines.push(
        `- \`${failure.file}\` › ${failure.title} (${failure.project}, ${failure.status})`,
        '',
        '  ```',
        ...failure.error.split('\n').map((line) => `  ${line}`),
        '  ```',
        '',
      );
  } else {
    lines.push('## Failures', '', 'None.', '');
  }
  lines.push(
    '## Withheld',
    '',
    `- Auth or fixture tests: ${summary.withheld.authOrFixtureTests} (their screenshots are never published).`,
    `- Tests that touched the sign-in service: ${summary.withheld.authSteps} (their screenshots are never published).`,
    `- Non-PNG or unsafe attachments: ${summary.withheld.attachments}.`,
    `- Traces: ${summary.withheld.traces}.`,
    '',
  );
  return lines.join('\n');
}

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(argument('root', process.cwd()));
  const lane = argument('lane', 'qa');
  const outDir = path.resolve(
    argument('out', path.join(process.env.RUNNER_TEMP ?? '/tmp', 'qa-evidence')),
  );
  try {
    const summary = buildEvidence({
      root,
      lane,
      outDir,
      needlesFile: argument('needles', undefined),
    });
    console.log(
      `Published ${summary.counts.passed} passed, ${summary.counts.failed} failed, ${summary.counts.skipped} skipped, ${summary.screenshots.length} safe screenshot(s) in ${path.relative(root, outDir)}.`,
    );
    for (const failure of summary.failures)
      console.log(`::warning::failed: ${failure.file} › ${failure.title}`);
  } catch (error) {
    console.log(`::error::${error.message}`);
    rmSync(outDir, { recursive: true, force: true });
    process.exit(1);
  }
}
