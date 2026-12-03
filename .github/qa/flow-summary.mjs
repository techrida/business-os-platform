import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  actionRequestIds,
  matchBackend,
  parseApiLog,
  parseTimings,
  readOptional,
} from './flow-backend.mjs';

import { percentile } from '../../perf/k6/percentile.cjs';
export { percentile };

/**
 * A gated flow needs at least 60 samples: then nearest-rank p95 is the 57th or later, so the slowest three samples (a
 * slow runner moment) cannot decide it, while a real regression (more than 5% of samples over the limit) still does.
 */
export const MIN_SAMPLES = 60;
const tooFew = (n) => `not enough samples (${n} of ${MIN_SAMPLES})`;

const shown = (value) => (value === undefined ? 'n/a' : Number(value.toFixed(2)));
const stats = (values) => [50, 95, 99].map((p) => shown(percentile(values, p)));
function verdict(values, limit) {
  const p95 = percentile(values, 95);
  if (p95 === undefined || !limit) return 'n/a';
  if (p95 > limit.poor) return 'poor';
  return p95 <= limit.good ? 'good' : 'ok';
}

/**
 * One row per attempt. A row recorded twice (a timings file collected or concatenated twice) has the same action
 * call, so it counts once. Other request IDs, such as a cached asset's, can repeat across real attempts and do not
 * identify one. A row with no matched action call is kept: a gated flow already fails on it.
 */
function distinctAttempts(rows, apiLog) {
  const seen = new Set();
  return rows.filter((row) => {
    const key = actionRequestIds(row, apiLog).join(' ');
    if (key === '') return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Successful page samples only; report failed attempts and unmatched backend samples separately. */
function evaluate(samples, apiLog, limits) {
  let poor = false;
  const lines = [
    '### Flow timings (measured; ms, nearest-rank percentiles; backend = sum of matched action request times)',
    '',
    '| flow | page n | failed | page p50 | page p95 | page p99 | page good / poor | page | backend n | unmatched | backend p50 | backend p95 | backend p99 | backend good / poor | backend |',
    '|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---|',
  ];
  for (const name of new Set([...Object.keys(limits), ...samples.map((row) => row.name)])) {
    const all = samples.filter((row) => row.name === name);
    const failed = all.filter((row) => !row.ok).length;
    const successful = distinctAttempts(
      all.filter((row) => row.ok),
      apiLog,
    );
    const page = successful.map((row) => row.pageMs);
    const backend = successful.map((row) => matchBackend(row, apiLog)).filter((ms) => ms !== null);
    const limit = limits[name] ?? {};
    const pageP95 = percentile(page, 95);
    let pageGrade = verdict(page, limit.page);
    if (pageGrade === 'ok' && limit.page.gate) {
      pageGrade =
        pageP95 > limit.page.gate
          ? 'over gate (' + limit.page.gate + ' ms)'
          : 'above the good line (' + limit.page.good + ' ms): Kuu decides whether to optimise';
    }
    let backendGrade = verdict(backend, limit.backend);
    const gated = limit.source === 'browser';
    if (gated && page.length < MIN_SAMPLES) pageGrade = tooFew(page.length);
    if (gated && backend.length < MIN_SAMPLES) backendGrade = tooFew(backend.length);
    poor ||=
      gated &&
      (page.length < MIN_SAMPLES ||
        backend.length !== page.length ||
        pageP95 > limit.page.gate ||
        pageGrade === 'poor' ||
        backendGrade === 'poor');
    const band = (range) => (range ? `${range.good} / ${range.poor}` : 'n/a');
    lines.push(
      `| ${[name, page.length, failed, ...stats(page), band(limit.page), pageGrade, backend.length, page.length - backend.length, ...stats(backend), band(limit.backend), backendGrade].join(' | ')} |`,
    );
  }
  return { report: lines.join('\n') + '\n', poor };
}

export function summarize(samples, apiLog, limits) {
  return evaluate(samples, apiLog, limits).report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2).filter((arg) => arg !== '--gate');
  const samples = parseTimings(readOptional(args[0] ?? '.dev/qa-flow-timings.jsonl'));
  const log = parseApiLog(readOptional(args[1] ?? '.dev/logs/api.log'));
  const limits = JSON.parse(
    readFileSync(args[2] ?? new URL('./flow-limits.json', import.meta.url), 'utf8'),
  );
  const { report, poor } = evaluate(samples, log, limits);
  process.stdout.write(report);
  if (process.argv.includes('--gate') && poor) process.exitCode = 1;
}
