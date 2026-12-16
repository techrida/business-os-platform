import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('B1 finance sees that stock valuation waits for receiving and billing', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, app, 'finance');
  try {
    await finance.page.goto('/settings/stock-valuation');
    await expect(
      finance.page.getByRole('heading', { level: 1, name: 'Stock valuation' }),
    ).toBeVisible();
    await expect(
      finance.page.getByText(
        'Stock valuation can start once receiving and billing are both in place.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(finance.page.getByRole('button', { name: 'Set start date' })).toHaveCount(0);
    await captureBoth(finance.page, 'f35-stock-valuation-unavailable');
    await finance.page.setViewportSize({ width: 390, height: 844 });
    await fits(finance.page);
  } finally {
    await finance.context.close();
  }

  const sales = await signInAs(browser, app, 'sales');
  try {
    await sales.page.goto('/settings/stock-valuation');
    await expect(sales.page).not.toHaveURL(/\/settings\/stock-valuation$/);
  } finally {
    await sales.context.close();
  }
});
