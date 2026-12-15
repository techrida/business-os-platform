import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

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
    await page.goto('/accounting/accounts');
    const emptyChart = page.getByRole('heading', {
      name: 'No accounts yet. Load the default chart or add the first account.',
    });
    const chart = page.getByRole('table', { name: 'Chart of accounts' });
    await expect(emptyChart.or(chart)).toBeVisible();
    if (await emptyChart.isVisible()) {
      await page.getByRole('button', { name: 'Load default chart', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Load default chart', exact: true })
        .click();
      await expect(chart).toBeVisible();
    }

    await page.goto('/accounting/periods');
    const noYear = page.getByRole('heading', {
      name: 'No fiscal year yet. Create the first one to date documents into periods.',
    });
    await expect(noYear.or(page.getByRole('table').first())).toBeVisible();
    if (await noYear.isVisible()) {
      await page.getByRole('button', { name: 'Create next fiscal year', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
      await expect(page.getByRole('table').first()).toBeVisible();
    }

    await page.goto('/accounting/books');
    if (await page.getByText('Setup', { exact: true }).isVisible()) {
      await page.getByRole('button', { name: 'Start trial', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Start trial', exact: true })
        .click();
    }
    await expect(page.getByText('Trial', { exact: true })).toBeVisible({ timeout: 120_000 });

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
    const invoiceNumber = await page.getByRole('heading', { level: 1 }).innerText();
    await page.goto('/accounting/trial-balance');
    await page.getByRole('link', { name: /Trade receivables/ }).click();
    const ledger = page.getByRole('table');
    const invoiceLine = ledger.getByRole('row').filter({ hasText: invoiceNumber });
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
