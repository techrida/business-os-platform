import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

const css = readFileSync(
  join(process.cwd(), 'src/app/(app)/invoices/_components/invoice.module.css'),
  'utf8',
);

// jsdom has no layout, so the desktop placement of the action row is checked in the stylesheet: two equal
// columns from the 1200px breakpoint the detail columns use, and a lone section takes the whole row.
it('lays the action row out as two columns on desktop, a lone section across both', () => {
  const desktop = /@media \(min-width: 1200px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  expect(desktop).toMatch(
    /\.actionRow \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/,
  );
  expect(desktop).toMatch(/\.actionRow > :only-child \{[^}]*grid-column: 1 \/ -1;/);
});
