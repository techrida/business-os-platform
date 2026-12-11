// The sweep opens every sidebar and Settings page as the Founder and runs axe with the WCAG 2.1 A and AA rules.
// It fails when any page has a critical or serious finding, or does not load twice in a row (X-G11).
// The table is in test-results/**/a11y-findings.md of the QA artifact and in the job log.
import { writeFileSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import {
  A11Y_EXTRA_ROUTES,
  blockingFindings,
  collectRoutes,
  findingsMarkdown,
  normalizeRoute,
  sweepRoute,
  type A11yFinding,
} from '../../helpers/a11y';
import { signInAs } from '../../helpers/memo-flow';

test('a11y sweep: every menu and Settings page, fails on serious findings', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(1_800_000);
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  try {
    const routes = await collectRoutes(founder.page);
    expect(routes.length).toBeGreaterThanOrEqual(20);

    const findings: A11yFinding[] = [];
    const swept: string[] = [];
    const seen = new Set(routes);
    const queue = [...routes];
    for (const route of A11Y_EXTRA_ROUTES) {
      if (!seen.has(route)) {
        seen.add(route);
        queue.push(route);
      }
    }
    while (queue.length > 0) {
      const route = queue.shift() as string;
      swept.push(route);
      await test.step(route, async () => {
        let result = await sweepRoute(founder.page, route);
        if (result.findings.some((finding) => finding.rule === 'page-did-not-load')) {
          result = await sweepRoute(founder.page, route);
        }
        findings.push(...result.findings);
        for (const href of result.tabHrefs) {
          const next = normalizeRoute(href);
          if (next !== null && !seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      });
    }

    const markdown = findingsMarkdown(swept, findings);
    writeFileSync(test.info().outputPath('a11y-findings.md'), markdown);
    writeFileSync(
      test.info().outputPath('a11y-findings.json'),
      JSON.stringify({ routes: swept, findings }, null, 2) + '\n',
    );
    await test.info().attach('a11y-findings.md', { body: markdown, contentType: 'text/markdown' });
    console.log(markdown);
    const blocking = blockingFindings(findings);
    expect(blocking, findingsMarkdown(swept, blocking)).toEqual([]);
  } finally {
    await founder.context.close();
  }
});
