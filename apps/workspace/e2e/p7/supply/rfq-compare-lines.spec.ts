// The line comparison of an RFQ (unit S05) against the real stack, on the p4-exit fixture's RFQ: three vendors, three
// recorded quotations, the cheapest recommended. The id comes from .github/qa/export-ids.sh; a missing id fails.
import { expect, test } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const RFQ_ID = process.env.BOS_E2E_COMPARE_RFQ_ID ?? '';

test('compare lines shows every line per vendor at desktop and phone width', async ({
  browser,
  baseURL,
}) => {
  expect(
    RFQ_ID,
    'BOS_E2E_COMPARE_RFQ_ID is written by .github/qa/export-ids.sh (the p4-exit RFQ)',
  ).not.toBe('');
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const { page } = founder;
    await page.goto(`/procurement/rfqs/${RFQ_ID}/compare`);
    await expect(page.getByRole('heading', { level: 1, name: 'Compare lines' })).toBeVisible();
    await expect(page.getByText('Recommended', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('table', { name: 'Line comparison' })).toBeVisible();
    await expect(page.getByText('Lowest', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('rowheader', { name: 'Warranty' })).toBeVisible();
    await captureBoth(page, 's05-compare-lines');

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    const cards = page.locator('section[aria-label]');
    await expect(cards.nth(1)).toBeVisible();
    expect(await cards.count()).toBeGreaterThanOrEqual(2);
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
