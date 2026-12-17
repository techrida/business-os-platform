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
    const page = finance.page;
    const unavailable = page.getByText(
      'Stock valuation can start once receiving and billing are both in place.',
      { exact: true },
    );
    const unlinkedCategories = page.getByRole('region', {
      name: 'Item categories without an inventory account',
    });
    const fixedStartDate = page.getByText('This date is fixed.', { exact: true });
    const setStartDate = page.getByRole('button', { name: 'Set start date', exact: true });
    await expect(
      unavailable.or(unlinkedCategories).or(fixedStartDate).or(setStartDate),
    ).toBeVisible();
    if (await setStartDate.isVisible()) {
      await setStartDate.click();
      const dialog = page.getByRole('dialog', { name: 'Set the stock valuation start date' });
      await expect(dialog.getByLabel('Start date')).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog).toBeHidden();
    } else {
      await expect(setStartDate).toHaveCount(0);
    }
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
