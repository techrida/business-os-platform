// Ledger > Chart of accounts against the real stack (P7 unit F04, browser check B1): Finance loads the default chart
// when the entity has none, every row of a fresh chart shows Example, and the Roles and links view lists the expense
// and bank accounts; the page fits a 390 px phone; Sales has no Ledger entry. A stack whose chart is already loaded
// skips the load and checks what is there. The books stay in setup on a stack (only F08 moves them), so the load
// applies at once and nothing waits for approval here; the approval route is proved by the API tests.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

test('finance loads the default chart, sees Example on every row and the links view lists expense and bank accounts', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, app, 'finance');
  const sales = await signInAs(browser, app, 'sales');
  try {
    const { page } = finance;
    await page.goto('/accounting/accounts');
    await expect(page.getByRole('heading', { level: 1, name: 'Chart of accounts' })).toBeVisible();

    const empty = page.getByRole('heading', {
      name: 'No accounts yet. Load the default chart or add the first account.',
    });
    const chart = page.getByRole('table', { name: 'Chart of accounts', exact: true });
    await expect(empty.or(chart)).toBeVisible();
    const fresh = await empty.isVisible();
    if (fresh) {
      await page.getByRole('button', { name: 'Load default chart' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Load default chart' }).click();
      await expect(page.getByText('Default chart loaded')).toBeVisible();
    }

    const receivables = chart.getByRole('row').filter({ hasText: 'Trade receivables' });
    await expect(receivables).toContainText('Example');
    if (fresh) {
      const rows = chart.locator('tbody tr');
      const count = await rows.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) await expect(rows.nth(i)).toContainText('Example');
    }

    await page.getByRole('link', { name: 'Roles and links' }).click();
    await expect(page).toHaveURL(/view=links/);
    await expect(page.getByRole('heading', { level: 2, name: 'Account roles' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Links' })).toBeVisible();
    await expect(
      page
        .getByRole('table', { name: 'Expense account', exact: true })
        .or(page.getByText('No expense account records yet.')),
    ).toBeVisible();
    await expect(
      page
        .getByRole('table', { name: 'Bank account', exact: true })
        .or(page.getByText('No bank account records yet.')),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);

    await sales.page.goto('/inbox');
    await expect(sales.page.getByRole('navigation', { name: 'Main', exact: true })).toBeVisible();
    await expect(
      sales.page
        .getByRole('navigation', { name: 'Main', exact: true })
        .getByRole('link', { name: 'Ledger', exact: true }),
    ).toHaveCount(0);
  } finally {
    await finance.context.close();
    await sales.context.close();
  }
});
