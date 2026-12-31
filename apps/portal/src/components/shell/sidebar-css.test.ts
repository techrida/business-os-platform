import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./sidebar.module.css', import.meta.url), 'utf8');

/** Every rule containing `.accountName`, with the container/media context it sits in (or '' at the top level). */
function accountNameBlocks(): Array<{ media: string; body: string }> {
  const blocks: Array<{ media: string; body: string }> = [];
  for (const rule of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (rule[1]!.includes('.accountName')) blocks.push({ media: '', body: rule[2]! });
  }
  const context = /(@container[^{]+|@media[^{]+)\{((?:[^{}]*\{[^}]*\})*)\s*\}/g;
  for (const m of css.matchAll(context)) {
    for (const b of m[2]!.matchAll(/([^{}]*)\{([^}]*)\}/g)) {
      if (b[1]!.includes('.accountName')) blocks.push({ media: m[1]!.trim(), body: b[2]! });
    }
  }
  return blocks;
}

describe('portal sidebar account name', () => {
  // The name is the account button's accessible name ("Your profile: <name>"), so a narrow rail
  // hides it visually only, never with display:none.
  it('never leaves the accessibility tree', () => {
    for (const { body } of accountNameBlocks()) {
      expect(body).not.toMatch(/display:\s*none/);
    }
  });

  it('gives way to the rail, leaving the picture', () => {
    const rail = accountNameBlocks().find((b) => /container[^)]*max-width:\s*160px/.test(b.media));
    expect(rail?.body).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(rail?.body).toMatch(/position:\s*absolute/);
  });
});
