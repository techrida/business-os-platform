import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/app/(app)/payables/payables.module.css'), 'utf8');

// jsdom has no layout. Below 1200px the bill reads in markup order (facts, totals and approval, tables). From
// 1200px the tables sit under the facts in the main column and the rail spans both rows beside them, its extra
// height going to the flexible second row so no gap opens under the facts.
it('places the bill tables under the facts and runs the rail beside both from 1200px', () => {
  const desktop = /@media \(min-width: 1200px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  expect(desktop).toMatch(/\.billLayout \{[^}]*grid-template-rows: auto 1fr;/);
  expect(desktop).toMatch(/\.billFacts \{[^}]*grid-area: 1 \/ 1;/);
  expect(desktop).toMatch(/\.billTables \{[^}]*grid-area: 2 \/ 1;/);
  expect(desktop).toMatch(/\.billRail \{[^}]*grid-area: 1 \/ 2 \/ 3 \/ 3;/);
});
