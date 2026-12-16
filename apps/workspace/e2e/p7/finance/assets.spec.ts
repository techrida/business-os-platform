import { expect, test } from '@playwright/test';
import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
test('finance can open the fixed asset register and asset classes at phone width', async ({
  browser,
  baseURL,
}) => {
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    await finance.page.goto('/assets');
    await expect(finance.page.getByRole('heading', { name: 'Assets', exact: true })).toBeVisible();
    await expect(finance.page.getByRole('link', { name: 'Add asset' })).toBeVisible();
    await finance.page.setViewportSize({ width: 390, height: 844 });
    await fits(finance.page);
    await finance.page.goto('/assets/classes');
    await expect(
      finance.page.getByRole('heading', { name: 'Asset classes', exact: true }),
    ).toBeVisible();
    await fits(finance.page);
  } finally {
    await finance.context.close();
  }
});
