import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

// perf#4 (P7 X-C21): a request must not hang when the queue store (Valkey) is down. Every enqueue outside a worker
// file goes through nudgeWithin or queueCallWithin (nudge-timeout.ts), which bound the call in time. This guard
// keeps it that way: a new unbounded `queue.add(` in a request path fails here with its file and line.
const SRC = fileURLToPath(new URL('../..', import.meta.url));
const WORKER_FILE = /\.(test|processor|sweeper|worker\.module|scheduler)\.ts$/;
const QUEUE_CALL = /\.add\(\s*[A-Z_]+_JOB|queue\.add\(|Queue\.add\(|\.addBulk\(/;
const BOUND = /queueCallWithin\(|nudgeWithin\(/;
const LOOKBACK = 5;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !WORKER_FILE.test(entry.name) ? [path] : [];
  });
}

it('every queue call in a request path has a time bound', () => {
  const hits: string[] = [];
  const unbounded: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!QUEUE_CALL.test(line)) return;
      const where = `${relative(SRC, file)}:${i + 1}`;
      hits.push(where);
      const window = lines.slice(Math.max(0, i - LOOKBACK), i + 1);
      if (!window.some((l) => BOUND.test(l))) unbounded.push(where);
    });
  }
  expect(unbounded, 'queue calls without queueCallWithin or nudgeWithin').toEqual([]);
  // A broken walk finds nothing and would pass; six bounded calls exist today.
  expect(hits.length).toBeGreaterThanOrEqual(6);
});
