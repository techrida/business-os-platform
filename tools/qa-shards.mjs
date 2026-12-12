// Longest measured spec first. Portal work occupies one bucket before assigning workspace files.
import { listedWorkspaceSpecs, timingRuns } from '../.github/qa/spec-counts.mjs';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function partition(seconds, count, files = Object.keys(seconds)) {
  if (!Number.isInteger(count) || count < 1 || count > 14)
    throw new Error('Unsupported QA shard count');
  // Shard 1 runs portal specs (77 s P2-P4 + 25 s P5 portal and scan-mode toggle) plus the pinned P5 workspace specs.
  const buckets = Array.from({ length: count }, (_, i) => ({
    seconds: i === 0 ? 102 : 0,
    files: [],
  }));
  const phase5 = /^e2e\/p5-.*\.spec\.ts$/;
  for (const file of files.filter((file) => phase5.test(file)).sort()) {
    buckets[0].files.push(file);
    buckets[0].seconds += seconds[file] ?? 1;
  }
  for (const [file, duration] of files
    .filter((file) => !phase5.test(file))
    .map((file) => [file, seconds[file] ?? 1])
    .sort((a, b) => b[1] - a[1])) {
    const bucket = buckets.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
    bucket.files.push(file);
    bucket.seconds += duration;
  }
  return buckets;
}

/** Every measured spec time: .github/qa/spec-seconds.json plus each .github/qa/spec-seconds/<module>.json. */
export function readSpecSeconds(root = '.') {
  const seconds = JSON.parse(readFileSync(path.join(root, '.github/qa/spec-seconds.json'), 'utf8'));
  for (const key of Object.keys(seconds)) {
    if (key.startsWith('e2e/p7/')) {
      const module = key.slice('e2e/p7/'.length).split('/')[0];
      throw new Error(
        `.github/qa/spec-seconds.json: ${key} belongs in .github/qa/spec-seconds/${module}.json`,
      );
    }
  }
  const dir = path.join(root, '.github/qa/spec-seconds');
  if (!existsSync(dir)) return seconds;
  for (const name of readdirSync(dir).sort()) {
    if (!/^[a-z0-9-]+\.json$/.test(name))
      throw new Error(
        `.github/qa/spec-seconds/${name}: the file name must be <module>.json in lower case`,
      );
    const module = name.slice(0, -'.json'.length);
    const entries = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
    for (const [key, value] of Object.entries(entries)) {
      if (!key.startsWith(`e2e/p7/${module}/`))
        throw new Error(`.github/qa/spec-seconds/${name}: ${key} is not under e2e/p7/${module}/`);
      if (!Number.isInteger(value) || value < 1)
        throw new Error(
          `.github/qa/spec-seconds/${name}: ${key} needs a whole number of seconds, 1 or more`,
        );
      seconds[key] = value;
    }
  }
  return seconds;
}

/** The two report-only jobs of other browsers. `project` is the Playwright project; `browser` what `playwright install` takes. */
export const SMOKE_JOBS = [
  {
    mode: 'smoke',
    id: 'firefox',
    shard: '1/1',
    ws: true,
    portal: false,
    project: 'firefox-smoke',
    browser: 'firefox',
  },
  {
    mode: 'smoke',
    id: 'webkit',
    shard: '1/1',
    ws: true,
    portal: false,
    project: 'webkit-smoke',
    browser: 'webkit',
  },
];

/** True when the QA workflow asks for the other-browser smoke: QA_SMOKE is '1' on a release pull request into main, or on a manual run with browser_smoke. */
export function smokeRuns(env = process.env) {
  return env.QA_SMOKE === '1';
}

export function matrix(selected, count) {
  const entries = selected.include;
  if (!entries.some((job) => job.ws && job.mode === 'specs')) return selected;
  const portal = entries.some((job) => job.portal);
  return {
    include: [
      ...Array.from({ length: count }, (_, i) => ({
        mode: 'specs',
        id: String(i + 1),
        shard: `${i + 1}/${count}`,
        ws: true,
        list: `shard-${i + 1}`,
        portal: portal && i === 0,
      })),
      ...entries.filter((job) => job.mode === 'quarantined'),
    ],
  };
}

/**
 * The smoke matrix of its own job, or null. It is never an entry of `matrix`: a smoke entry in the `workspace` matrix
 * would make the blocking `qa required` check wait for it, even with continue-on-error.
 */
export function smokeMatrix(selected, { smoke = false } = {}) {
  const entries = selected.include;
  if (!smoke || !entries.some((job) => job.ws && job.mode === 'specs')) return null;
  return { include: SMOKE_JOBS.map((job) => ({ ...job })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const count = Number(process.env.QA_SHARDS);
  const seconds = readSpecSeconds();
  if (process.argv[2] === '--matrix') {
    const selected = JSON.parse(process.env.SELECTED);
    const result = matrix(selected, count);
    const smoke = smokeMatrix(selected, { smoke: smokeRuns() });
    appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(result)}\n`);
    appendFileSync(process.env.GITHUB_OUTPUT, `smoke=${smoke ? 'true' : 'false'}\n`);
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `smoke-matrix=${JSON.stringify(smoke ?? { include: [] })}\n`,
    );
    if (smoke) console.log('Other-browser smoke: firefox and webkit jobs added (report only).');
    else if (smokeRuns())
      console.log(
        'Other-browser smoke: not on this run (a selection with no workspace specs needs no smoke).',
      );
    else
      console.log(
        'Other-browser smoke: not on this run (release pull requests and manual runs with browser_smoke only).',
      );
  } else {
    const files = [...listedWorkspaceSpecs('')].map((file) => `e2e/${file}`);
    console.log(
      timingRuns()
        ? 'Timing specs (e2e/timing/): included (release pull request).'
        : 'Timing specs (e2e/timing/): left out (not a release pull request).',
    );
    const buckets = partition(seconds, count, files);
    buckets.forEach(({ files }, i) =>
      writeFileSync(`.github/qa/shard-${i + 1}.txt`, files.join('\n') + '\n'),
    );
  }
}
