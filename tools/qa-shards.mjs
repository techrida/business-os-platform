// Longest measured spec first. Portal work occupies one bucket before assigning workspace files.
import { listedWorkspaceSpecs } from '../.github/qa/spec-counts.mjs';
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
  throw new Error('not implemented');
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const count = Number(process.env.QA_SHARDS);
  const seconds = JSON.parse(readFileSync('.github/qa/spec-seconds.json', 'utf8'));
  if (process.argv[2] === '--matrix') {
    const result = matrix(JSON.parse(process.env.SELECTED), count);
    appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(result)}\n`);
  } else {
    const files = [...listedWorkspaceSpecs('')].map((file) => `e2e/${file}`);
    const buckets = partition(seconds, count, files);
    buckets.forEach(({ files }, i) =>
      writeFileSync(`.github/qa/shard-${i + 1}.txt`, files.join('\n') + '\n'),
    );
  }
}
