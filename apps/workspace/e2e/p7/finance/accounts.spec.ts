import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('finance loads the default chart, sees Example on every row and the links view lists expense and bank accounts', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, app, 'finance');
  try {
    const { page } = finance;
    await page.goto('/accounting/accounts');
    await expect(page.getByRole('heading', { level: 1, name: 'Chart of accounts' })).toBeVisible();
    const empty = page.getByRole('heading', {
      name: 'No accounts yet. Load the default chart or add the first account.',
    });
    const table = page.getByRole('table', { name: 'Chart of accounts' });
    // The loading skeleton has the same page heading; wait for the resolved chart before choosing a branch.
    await expect(empty.or(table)).toBeVisible();
    if (await empty.isVisible()) {
      await page.getByRole('button', { name: 'Load default chart', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Load default chart', exact: true })
        .click();
    }
    await expect(
      table
        .getByRole('row')
        .filter({ hasText: 'Trade receivables' })
        .getByText('Example', { exact: true }),
    ).toBeVisible();
    const rows = table.locator('tbody tr');
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(rows.filter({ has: page.getByText('Example', { exact: true }) })).toHaveCount(
      await rows.count(),
    );
    await captureBoth(page, 'f04-chart-of-accounts');
    await page.getByRole('link', { name: 'Roles and links', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Account roles', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Links', exact: true })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Expense account', exact: true })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Bank account', exact: true })).toBeVisible();
    await captureBoth(page, 'f04-roles-and-links');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await finance.context.close();
  }
  const sales = await signInAs(browser, app, 'sales');
  try {
    await expect(sales.page.getByRole('link', { name: 'Ledger', exact: true })).toHaveCount(0);
  } finally {
    await sales.context.close();
  }
});
