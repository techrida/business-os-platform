import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./top-bar.module.css', import.meta.url), 'utf8');

/** Every `.accountName { ... }` block, with the media query it sits in (or '' at the top level). */
function accountNameBlocks(): Array<{ media: string; body: string }> {
  const blocks: Array<{ media: string; body: string }> = [];
  const media = /@media([^{]+)\{((?:[^{}]*\{[^}]*\})*)\s*\}/g;
  for (const m of css.matchAll(media)) {
    for (const b of m[2]!.matchAll(/\.accountName\s*\{([^}]*)\}/g)) {
      blocks.push({ media: m[1]!.trim(), body: b[1]! });
    }
  }
  return blocks;
}

describe('top bar account name', () => {
  // The name is the account button's accessible name ("Your profile: <name>"), so a narrow bar hides it visually
  // only, never with display:none.
  it('never leaves the accessibility tree', () => {
    expect(css).not.toMatch(/\.accountName\s*\{[^}]*display:\s*none/);
  });

  it('gives way to the navigation below 1280px, leaving the picture', () => {
    const narrow = accountNameBlocks().find((b) => /max-width:\s*1279px/.test(b.media));
    expect(narrow?.body).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(narrow?.body).toMatch(/position:\s*absolute/);
  });
});
