import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

// A live region inside `aria-busy="true"` is held back by screen readers, so "Loading" is never
// announced. X-G11 moves every loading status line outside the busy element; this guard keeps a new
// loading screen from putting it back inside.

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));

/** True when a `role="status"` element sits inside, or is, the `aria-busy="true"` element. */
function statusInsideBusy(source: string): boolean {
  const busyTags = [...source.matchAll(/<[A-Za-z][\w.]*\b[^>]*aria-busy="true"[^>]*>/g)];
  if (busyTags.length === 0) return false;
  if (busyTags.some((tag) => tag[0].includes('role="status"'))) return true;
  const firstStatus = source.indexOf('role="status"');
  const firstBusy = busyTags[0]?.index ?? -1;
  return firstStatus > firstBusy;
}

function sources(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.next')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sources(path));
    else if (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)) found.push(path);
  }
  return found;
}

it('no status line sits inside a busy region, in either app', () => {
  const offenders = ['apps/workspace/src', 'apps/portal/src']
    .flatMap((dir) => sources(join(repo, dir)))
    .filter((file) => statusInsideBusy(readFileSync(file, 'utf8')))
    .map((file) => relative(repo, file).split(sep).join('/'));

  expect(
    offenders,
    `A loading status line must sit outside the aria-busy="true" region:\n${offenders.join('\n')}`,
  ).toEqual([]);
});

it('the rule catches the old shape and passes the new one', () => {
  expect(
    statusInsideBusy(
      '<Page aria-busy="true"><p className="sr-only" role="status">Loading</p></Page>',
    ),
  ).toBe(true);
  expect(
    statusInsideBusy(
      '<><p className="sr-only" role="status">Loading</p><Page aria-busy="true"></Page></>',
    ),
  ).toBe(false);
  expect(statusInsideBusy('<div role="status" aria-busy="true">Loading</div>')).toBe(true);
});
