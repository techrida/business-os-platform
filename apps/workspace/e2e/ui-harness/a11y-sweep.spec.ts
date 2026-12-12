import { expect, test } from '@playwright/test';

import {
  A11Y_EXTRA_ROUTES,
  blockingFindings,
  findingsMarkdown,
  normalizeRoute,
  scanPage,
  sweepRoute,
  type A11yFinding,
} from '../helpers/a11y';

/**
 * The accessibility sweep helper must find axe violations, leave out the dev-tools parts of the
 * page, turn a page that never loads into a row, and write one table row per route. A plain page
 * needs no stack: `pnpm --filter @bos/workspace exec playwright test --project=ui`.
 */

const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

function fixture(main: string, after = ''): string {
  return `<!doctype html><html lang="en"><head><title>Fixture</title></head><body><main id="main"><h1>Fixture</h1>${main}</main>${after}</body></html>`;
}

test('a11y sweep: scanPage reports a missing alt text and an unnamed button', async ({ page }) => {
  await page.setContent(fixture(`<img src="${GIF}"><button type="button"></button>`));

  const findings = await scanPage(page, '/fixture');

  expect(findings.map((f) => f.rule).sort()).toEqual(['button-name', 'image-alt']);
  for (const finding of findings) {
    expect(finding.route).toBe('/fixture');
    expect(finding.impact).toBe('critical');
    expect(finding.nodes).toBe(1);
    expect(finding.helpUrl).not.toBe('');
  }
});

test("a11y sweep: the dev menu and Next's overlay are not scanned, and a broken page is a row, not a failure", async ({
  page,
}) => {
  await page.setContent(
    fixture(
      '',
      `<div data-marker="BOS_DEV_MENU"><img src="${GIF}"><button type="button"></button></div>`,
    ),
  );
  expect(await scanPage(page, '/fixture')).toEqual([]);

  const broken = await sweepRoute(page, 'http://127.0.0.1:9/nothing');
  expect(broken.tabHrefs).toEqual([]);
  expect(broken.findings).toHaveLength(1);
  expect(broken.findings[0]).toMatchObject({
    rule: 'page-did-not-load',
    impact: 'unknown',
    nodes: 0,
  });

  expect(normalizeRoute('/invoices?page=2#top')).toBe('/invoices');
  for (const href of [
    '//evil.test/x',
    'https://x.test/',
    '/api/x',
    '/auth/logout',
    '/dev/personas',
    '/settings/audit/export',
  ]) {
    expect(normalizeRoute(href), href).toBeNull();
  }
});

test('a11y sweep: the findings table has a row for every route, clean ones too', () => {
  const markdown = findingsMarkdown(
    ['/a', '/b'],
    [
      {
        route: '/b',
        rule: 'image-alt',
        impact: 'critical',
        help: 'Images must have alternate text',
        helpUrl: 'https://example.test/image-alt',
        nodes: 2,
        firstTarget: 'img',
      },
      {
        route: '/b',
        rule: 'x|y',
        impact: 'minor',
        help: 'Pipe | test',
        helpUrl: '',
        nodes: 1,
        firstTarget: '',
      },
    ],
  );
  const lines = markdown.split('\n');

  expect(lines).toContain(
    'Routes scanned: 2. Findings: 2 (critical 1, serious 0, moderate 0, minor 1, unknown 0).',
  );
  expect(lines).toContain('| /a | none | - | 0 | - | - |');
  const imageAlt =
    '| /b | image-alt | critical | 2 | `img` | [Images must have alternate text](https://example.test/image-alt) |';
  const pipe = '| /b | x\\|y | minor | 1 | - | Pipe \\| test |';
  expect(lines).toContain(imageAlt);
  expect(lines).toContain(pipe);
  expect(lines.indexOf(imageAlt)).toBeLessThan(lines.indexOf(pipe));
});

test('a11y sweep: critical, serious and a page that did not load fail; moderate and minor do not', () => {
  const finding = (impact: A11yFinding['impact'], rule: string = impact): A11yFinding => ({
    route: '/fixture',
    rule,
    impact,
    help: 'help',
    helpUrl: '',
    nodes: 1,
    firstTarget: 'x',
  });
  const critical = finding('critical');
  const serious = finding('serious');
  const moderate = finding('moderate');
  const minor = finding('minor');
  const didNotLoad: A11yFinding = {
    ...finding('unknown', 'page-did-not-load'),
    nodes: 0,
    firstTarget: '',
  };

  expect(blockingFindings([critical, serious, moderate, minor, didNotLoad])).toEqual([
    critical,
    serious,
    didNotLoad,
  ]);
});

test('a11y sweep: every extra route is already normalized and not a create form', () => {
  for (const route of A11Y_EXTRA_ROUTES) {
    expect(normalizeRoute(route), route).toBe(route);
    expect(route.endsWith('/new'), route).toBe(false);
  }
  expect(A11Y_EXTRA_ROUTES).toEqual([...A11Y_EXTRA_ROUTES].sort((a, b) => a.localeCompare(b)));
  expect(new Set(A11Y_EXTRA_ROUTES).size).toBe(A11Y_EXTRA_ROUTES.length);
});
