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
export const A11Y_IMPACT_ORDER: readonly A11yImpact[] = ['critical', 'serious', 'moderate', 'minor', 'unknown'];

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
  throw new Error('not implemented');
}

/**
 * Opens the route, waits until the page frame has finished loading, then scans it. Never throws.
 * `tabHrefs`: the raw `href` of every link inside a `<nav>` of the page body (hub tabs, `TabNav`).
 */
export async function sweepRoute(page: Page, route: string): Promise<{ findings: A11yFinding[]; tabHrefs: string[] }> {
  throw new Error('not implemented');
}

/** A link target as a route to sweep, or null when it is not a page a person reads. */
export function normalizeRoute(href: string): string | null {
  throw new Error('not implemented');
}

/** Every page the signed-in person can reach from the sidebar and the Settings landing page. */
export async function collectRoutes(page: Page): Promise<string[]> {
  throw new Error('not implemented');
}


/** The findings table: one row per finding, and one `none` row for each route with no finding. */
export function findingsMarkdown(routes: readonly string[], findings: readonly A11yFinding[]): string {
  throw new Error('not implemented');
}
