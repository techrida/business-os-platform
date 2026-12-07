// C06: the header search box finds a customer, a quotation and an invoice, and Enter opens the first hit. It records
// the `global-search` timing sample (.github/qa/flow-limits.json). Read-only: it changes no fixture data.
import { expect, test, type Page } from '@playwright/test';

import { timeAction } from '../../helpers/flow-timing';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

/** The text of the first link in the list page's main area that matches `pattern`. */
async function firstListed(page: Page, path: string, pattern: RegExp): Promise<string> {
  await page.goto(path);
  const link = page.getByRole('main').getByRole('link', { name: pattern }).first();
  await expect(link).toBeVisible();
  const text = (await link.textContent())?.trim() ?? '';
  const match = pattern.exec(text);
  expect(match, `a ${path} row matching ${pattern.source}`).not.toBeNull();
  return match![0];
}

test('finds a customer, a quotation and an invoice from the header and opens the first', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  const { page } = signed;
  try {
    const quotation = await firstListed(page, '/quotations', /QT-[\d/]+-\d+/);
    const invoice = await firstListed(page, '/invoices', /INV-[\d/]+-\d+/);
    const customer = process.env.BOS_E2E_PAYMENT_CUSTOMER ?? 'Dev Customer Co';

    await page.goto('/inbox');
    const searchbox = page.getByRole('searchbox', { name: 'Search', exact: true });
    const results = page.getByRole('region', { name: 'Search results' });
    await page.locator('body').press('/');
    await expect(searchbox).toBeFocused();

    await searchbox.fill(quotation);
    await expect(results.getByRole('heading', { name: 'Quotations', exact: true })).toBeVisible();
    await expect(results.getByRole('link', { name: quotation }).first()).toBeVisible();

    await searchbox.fill(customer);
    await expect(results.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible();
    await captureBoth(page, 'c06-global-search-open');

    await searchbox.fill(invoice);
    await expect(results.getByRole('heading', { name: 'Invoices', exact: true })).toBeVisible();
    const first = results.getByRole('listitem').first().getByRole('link');
    const href = await first.getAttribute('href');
    expect(href).not.toBeNull();
    await searchbox.press('Enter');
    await expect(page).toHaveURL((url) => url.pathname === href);

    // Timing sample: with text in the box and the panel closed, a click reopens it and searches again.
    await page.goto('/inbox');
    await searchbox.fill(customer);
    await expect(results).toBeVisible();
    await searchbox.press('Escape');
    await expect(results).toBeHidden();
    await expect(searchbox).toHaveValue(customer);
    await timeAction(
      'global-search',
      searchbox,
      results.getByRole('heading', { name: 'Customers', exact: true }),
      async () => {},
    );

    // Narrow screens keep the page from scrolling sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await signed.context.close();
  }
});
