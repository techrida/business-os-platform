import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.next')) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [path] : [];
  });
}

/** Loading announcements precede their busy region so screen readers do not hold them back. */
function statusInsideBusy(source: string): boolean {
  const busy = [...source.matchAll(/<[A-Za-z][\w.]*\b[^>]*aria-busy="true"[^>]*>/g)];
  if (busy.length === 0) return false;
  if (busy.some((tag) => tag[0].includes('role="status"'))) return true;
  return source.indexOf('role="status"') > busy[0]!.index;
}

it('no status line sits inside a busy region, in either app', () => {
  const offenders = ['apps/workspace/src', 'apps/portal/src']
    .flatMap((dir) => sources(join(repo, dir)))
    .filter((file) => statusInsideBusy(readFileSync(file, 'utf8')))
    .map((file) => relative(repo, file));
  expect(offenders, offenders.join('\n')).toEqual([]);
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
