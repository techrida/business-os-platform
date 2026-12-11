import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/** The WCAG 2.1 A and AA rule tags of axe-core. NFR-5.14 asks for WCAG 2.1 AA. */
export const A11Y_TAGS: readonly string[] = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** Parts of the page that are not the product: the dev-tools menu and Next's tool overlay. */
export const A11Y_EXCLUDE: readonly string[] = ['[data-marker="BOS_DEV_MENU"]', 'nextjs-portal'];

/** Links that are not pages a person reads. */
export const A11Y_SKIP_PREFIXES: readonly string[] = ['/api/', '/auth/', '/dev/'];

export type A11yImpact = 'critical' | 'serious' | 'moderate' | 'minor' | 'unknown';

/** Worst first. The order of the summary counts and of the rows of one route. */
export const A11Y_IMPACT_ORDER: readonly A11yImpact[] = [
  'critical',
  'serious',
  'moderate',
  'minor',
  'unknown',
];

export interface A11yFinding {
  route: string;
  /** axe rule id, for example `image-alt`; `page-did-not-load` when the page never finished loading. */
  rule: string;
  impact: A11yImpact;
  help: string;
  /** '' for `page-did-not-load`. */
  helpUrl: string;
  /** How many elements on the page break the rule. 0 for `page-did-not-load`. */
  nodes: number;
  /** CSS selector of the first element that breaks the rule; '' for `page-did-not-load`. */
  firstTarget: string;
}

/** How long one page may take to show its finished frame before it counts as `page-did-not-load`. */
export const A11Y_PAGE_WAIT_MS = 15_000;

/** Runs axe on the page as it is now. Never throws because of a finding. */
export async function scanPage(page: Page, route: string): Promise<A11yFinding[]> {
  let builder = new AxeBuilder({ page }).withTags([...A11Y_TAGS]);
  for (const selector of A11Y_EXCLUDE) {
    builder = builder.exclude(selector);
  }
  const results = await builder.analyze();
  return results.violations.map((v) => ({
    route,
    rule: v.id,
    impact: v.impact ?? 'unknown',
    help: v.help,
    helpUrl: v.helpUrl,
    nodes: v.nodes.length,
    firstTarget: v.nodes[0] ? v.nodes[0].target.map(String).join(' ') : '',
  }));
}

/**
 * Opens the route, waits until the page frame has finished loading, then scans it. Never throws.
 * `tabHrefs`: the raw `href` of every link inside a `<nav>` of the page body (hub tabs, `TabNav`).
 */
export async function sweepRoute(
  page: Page,
  route: string,
): Promise<{ findings: A11yFinding[]; tabHrefs: string[] }> {
  try {
    await page.goto(route);
    await page
      .locator('main#main:not([aria-busy="true"])')
      .first()
      .waitFor({ state: 'visible', timeout: A11Y_PAGE_WAIT_MS });
    const findings = await scanPage(page, route);
    const tabHrefs = await page
      .locator('main#main nav a[href]')
      .evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
    return { findings, tabHrefs };
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    return {
      findings: [
        {
          route,
          rule: 'page-did-not-load',
          impact: 'unknown',
          help: message.split('\n')[0] ?? '',
          helpUrl: '',
          nodes: 0,
          firstTarget: '',
        },
      ],
      tabHrefs: [],
    };
  }
}

/** A link target as a route to sweep, or null when it is not a page a person reads. */
export function normalizeRoute(href: string): string | null {
  const route = href.split(/[?#]/)[0] ?? '';
  if (
    !route.startsWith('/') ||
    route.startsWith('//') ||
    A11Y_SKIP_PREFIXES.some((prefix) => route.startsWith(prefix)) ||
    route.endsWith('/export')
  ) {
    return null;
  }
  return route;
}

/** Every page the signed-in person can reach from the sidebar and the Settings landing page. */
export async function collectRoutes(page: Page): Promise<string[]> {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.waitFor({ state: 'visible' });
  const navHrefs = await nav
    .locator('a[href]')
    .evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
  await page.goto('/settings');
  const list = page.getByRole('list', { name: 'Settings sections' });
  await list.waitFor({ state: 'visible' });
  const settingsHrefs = await list
    .locator('a[href]')
    .evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
  const routes = ['/settings', ...navHrefs, ...settingsHrefs]
    .map(normalizeRoute)
    .filter((route): route is string => route !== null);
  return [...new Set(routes)].sort();
}

/** Impacts that fail the sweep (card A-05 option (a): fails only on serious findings; critical is worse). */
export const A11Y_BLOCKING_IMPACTS: readonly A11yImpact[] = ['critical', 'serious'];

/** Findings that fail the sweep: a blocking impact, or a page that did not load twice in a row. */
export function blockingFindings(findings: readonly A11yFinding[]): A11yFinding[] {
  return findings.filter(
    (f) => A11Y_BLOCKING_IMPACTS.includes(f.impact) || f.rule === 'page-did-not-load',
  );
}

/**
 * Pages under the staff menu that the sweep cannot reach through a <nav> link (X-G10 hand-off). Each is
 * already in the form normalizeRoute returns. Filled in from the findings file in build step 4.
 */
export const A11Y_EXTRA_ROUTES: readonly string[] = [
  '/leave/admin',
  '/leave/admin/accrual-runs',
  '/performance/cycles',
  '/reports/commercial',
  '/reports/lost-deals',
  '/settings/access/history',
  '/settings/company-setup',
  '/settings/denied',
  '/settings/departments/unassigned',
  '/settings/finance',
  '/settings/integrations',
  '/settings/inventory',
  '/settings/organisation',
  '/settings/people',
  '/settings/sales-and-purchasing',
  '/settings/users/flagged',
  '/verification',
];

function cell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** The findings table: one row per finding, and one `none` row for each route with no finding. */
export function findingsMarkdown(
  routes: readonly string[],
  findings: readonly A11yFinding[],
): string {
  const counts = A11Y_IMPACT_ORDER.map(
    (impact) => `${impact} ${findings.filter((f) => f.impact === impact).length}`,
  );
  const lines = [
    '# Accessibility sweep (report only)',
    '',
    'Rules: axe-core WCAG 2.1 A and AA (tags wcag2a, wcag2aa, wcag21a, wcag21aa).',
    `Routes scanned: ${routes.length}. Findings: ${findings.length} (${counts.join(', ')}).`,
    '',
    '| Route | Rule | Impact | Elements | First element | Help |',
    '|---|---|---|---|---|---|',
  ];
  for (const route of routes) {
    const ofRoute = findings
      .filter((f) => f.route === route)
      .sort(
        (a, b) =>
          A11Y_IMPACT_ORDER.indexOf(a.impact) - A11Y_IMPACT_ORDER.indexOf(b.impact) ||
          a.rule.localeCompare(b.rule),
      );
    if (ofRoute.length === 0) {
      lines.push(`| ${cell(route)} | none | - | 0 | - | - |`);
      continue;
    }
    for (const f of ofRoute) {
      const first = f.firstTarget === '' ? '-' : `\`${f.firstTarget}\``;
      const help = f.helpUrl === '' ? f.help : `[${f.help}](${f.helpUrl})`;
      lines.push(
        `| ${[route, f.rule, f.impact, String(f.nodes), first, help].map(cell).join(' | ')} |`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
