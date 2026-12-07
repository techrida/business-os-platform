import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * CSS contract for the phone pass (X-M02). On a touch screen (`(pointer: coarse)`) a finger is the
 * pointer, so small and medium buttons and the header bell are at least 44px, as the form fields
 * already are (field.module.css, UIP-FORM-010). The stylesheets are read as text.
 */
const src = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

interface Block {
  selectors: string[];
  body: string;
}

function readCss(file: string): string {
  return readFileSync(resolve(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

function blocksOf(css: string): Block[] {
  const found: Block[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    found.push({
      selectors: (match[1] ?? '').split(',').map((s) => s.trim()),
      body: match[2] ?? '',
    });
  }
  return found;
}

/** The rule blocks found inside every `@media (pointer: coarse) { ... }` of the file. */
function coarseBlocks(file: string): Block[] {
  const css = readCss(file);
  const marker = '@media (pointer: coarse)';
  const found: Block[] = [];
  let from = css.indexOf(marker);
  while (from !== -1) {
    const open = css.indexOf('{', from);
    if (open === -1) break;
    let depth = 0;
    let close = open;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}') depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
    found.push(...blocksOf(css.slice(open + 1, close)));
    from = css.indexOf(marker, close);
  }
  return found;
}

describe('touch targets on a touch screen (X-M02)', () => {
  it('small and medium buttons are 44px tall on a touch screen', () => {
    const block = coarseBlocks('components/ui/button.module.css').find(
      (b) => b.selectors.includes('.small') && b.selectors.includes('.medium'),
    );
    expect(block).toBeDefined();
    expect(block?.body).toMatch(/min-height:\s*44px/);
  });

  it('the bell is a 44px square on a touch screen', () => {
    const block = coarseBlocks('app/(app)/notifications-bell.module.css').find((b) =>
      b.selectors.includes('.button'),
    );
    expect(block).toBeDefined();
    expect(block?.body).toMatch(/width:\s*44px/);
    expect(block?.body).toMatch(/height:\s*44px/);
  });
});
