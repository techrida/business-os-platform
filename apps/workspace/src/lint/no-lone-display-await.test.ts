import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// A page that awaits the display settings on their own line before it reads its data makes one full round trip to
// the API before its own reads start (on a soft navigation the layout does not run, so nothing else has started that
// read). Start the read early and await it after the data reads, or put it in the same `Promise.all` as a data read.

const SRC = join(__dirname, '..');
const APP = join(SRC, 'app', '(app)');

const LONE_DISPLAY_AWAIT =
  /^\s*(?:const|let)\s+[^=]+=\s*await\s+get(?:NumberSystems|DateFormat|DisplaySettings)\(\)\s*;?\s*$/;

function pages(): string[] {
  return readdirSync(APP, { recursive: true, encoding: 'utf8' })
    .filter((file) => file === 'page.tsx' || file.endsWith(`${sep}page.tsx`))
    .map((file) => join(APP, file));
}

function offenders(): string[] {
  const bad: string[] = [];
  for (const file of pages()) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (LONE_DISPLAY_AWAIT.test(line)) {
          bad.push(`${relative(SRC, file).split(sep).join('/')}:${i + 1}`);
        }
      });
  }
  return bad;
}

describe('display reads in pages', () => {
  it('scans the signed-in pages', () => {
    expect(pages().length).toBeGreaterThan(50);
  });

  it('no page awaits a display read on its own before its data', () => {
    expect(offenders()).toEqual([]);
  });
});
