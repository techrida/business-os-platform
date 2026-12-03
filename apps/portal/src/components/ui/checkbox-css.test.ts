import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

// A ticked box must keep its fill under the pointer, or the white tick disappears. jsdom has no
// cascade for :hover, so this reads the stylesheet. The workspace's ui Playwright job
// (e2e/ui-harness/checkbox-hover.spec.ts) checks the same rules in a real browser.

const css = readFileSync(join(__dirname, 'checkbox.module.css'), 'utf8');

/** Every `.box` rule that applies on hover, with its selector list and body. */
function hoverRules(): { selectors: string[]; body: string }[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, head, body]) => ({
      selectors: head!
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split(/,(?![^(]*\))/)
        .map((s) => s.replace(/\s+/g, '')),
      body: body!,
    }))
    .filter((rule) => rule.selectors.some((s) => s.startsWith('.box') && s.includes(':hover')));
}

it('lightens an empty box on hover, never a ticked or partly ticked one', () => {
  const light = hoverRules().filter((r) => r.body.includes('var(--checkbox-hover-bg)'));
  expect(light).toHaveLength(1);
  for (const selector of light[0]!.selectors) {
    expect(selector).toContain(":not([data-state='checked'])");
    expect(selector).toContain(":not([data-state='indeterminate'])");
  }
});

it('darkens a ticked or partly ticked box on hover, unless disabled', () => {
  const dark = hoverRules().filter((r) =>
    r.body.includes('background: var(--action-primary-hover)'),
  );
  expect(dark).toHaveLength(1);
  const selectors = dark[0]!.selectors;
  expect(selectors.some((s) => s.startsWith(".box[data-state='checked']:hover"))).toBe(true);
  expect(selectors.some((s) => s.startsWith(".box[data-state='indeterminate']:hover"))).toBe(true);
  for (const selector of selectors) {
    expect(selector).toContain(':not([data-disabled])');
    expect(selector).toContain(":not([aria-disabled='true'])");
    expect(selector).toContain(':not(:disabled)');
  }
});

it('keeps a ticked box Highlight under the pointer in high contrast mode', () => {
  const forced = css.slice(css.indexOf('@media (forced-colors: active)'));
  const highlight = hoverRules().filter(
    (r) => forced.includes(r.body) && r.body.includes('background: Highlight'),
  );
  expect(highlight).toHaveLength(1);
  const darkHover = hoverRules().find((r) =>
    r.body.includes('background: var(--action-primary-hover)'),
  )!;
  // The same selectors, so the high contrast rule is never out-ranked by the darker hover.
  for (const selector of darkHover.selectors) expect(highlight[0]!.selectors).toContain(selector);
});
