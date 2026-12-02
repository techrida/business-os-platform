import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

const css = readFileSync(
  join(process.cwd(), 'src/components/p2/quotations/detail.module.css'),
  'utf8',
);

// jsdom has no layout. On desktop the current revision (facts, totals, line items) takes a wide main column and the
// history side (After acceptance first) a narrower right rail; an even split clipped the line items table.
it('gives the revision a 2fr main column and the history a 1fr right rail from 1024px', () => {
  const desktop = /@media \(min-width: 1024px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  expect(desktop).toMatch(
    /\.mainAndRail \{[^}]*grid-template-columns: minmax\(0, 2fr\) minmax\(280px, 1fr\);/,
  );
  expect(desktop).toMatch(/\.revisionStack \{[^}]*grid-area: 1 \/ 1;/);
  expect(desktop).toMatch(/\.historyStack \{[^}]*grid-area: 1 \/ 2;/);
});
