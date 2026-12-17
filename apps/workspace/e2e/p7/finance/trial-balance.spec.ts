import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { ensureTrialBooks } from './books-helpers';

test('Finance opens the trial balance and its totals stay visible on a phone', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const invoiceId = process.env.BOS_E2E_INVOICE_ISSUED;
  expect(invoiceId, 'BOS_E2E_INVOICE_ISSUED is set by .github/qa/export-ids.sh').toBeTruthy();
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const { page } = finance;
    await ensureTrialBooks(page);

    await page.goto('/accounting/trial-balance');
    await expect(page.getByRole('heading', { level: 1, name: 'Trial balance' })).toBeVisible();
    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    const total = table
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: 'Total' }) });
    await expect(total).toBeVisible();
    const cells = total.getByRole('cell');
    const debitTotal = await cells.nth(0).innerText();
    await expect(cells.nth(1)).toHaveText(debitTotal);

    await page.goto(`/invoices/${invoiceId}`);
    const invoiceHeading = page.getByRole('heading', { level: 1 });
    await expect(invoiceHeading).toContainText(/INV-/i);
    const invoiceNumber = (await invoiceHeading.innerText()).trim();
    await page.goto('/accounting/trial-balance');
    await page.getByRole('link', { name: /Trade receivables/ }).click();
    const ledger = page.getByRole('table');
    const invoiceLine = ledger.getByRole('row').filter({ hasText: invoiceNumber }).first();
    await expect(invoiceLine).toBeVisible();
    await invoiceLine.getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1, name: /Journal/ })).toBeVisible();
    await page.getByRole('link', { name: 'Open source', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/invoices/${invoiceId}$`));

    await page.goto('/accounting/trial-balance');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  } finally {
    await finance.context.close();
  }
});
