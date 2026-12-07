// Inventory > Stock and Movements against the real stack (unit S23): the warehouse persona opens both tabs, unticks
// "Only items with stock" and filters the movements by type. The QA stack has no stock until goods receipts post it
// (S26), so either the table or the empty state passes.
import { expect, test, type Locator, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

const trigger = (page: Page, label: RegExp): Locator =>
  page
    .locator('main form[role="search"] button[aria-haspopup="listbox"]')
    .and(page.getByRole('button', { name: label }));

test('the warehouse person opens Stock and Movements and filters them', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const warehouse = await signInAs(browser, app, 'warehouse');
  const { page } = warehouse;
  try {
    await test.step('open Stock and clear Only items with stock', async () => {
      await page.goto('/inventory/stock');
      await expect(page.getByRole('heading', { level: 1, name: 'Stock' })).toBeVisible();
      const tabs = page.getByRole('navigation', { name: 'Stock' });
      await expect(tabs.getByRole('link', { name: 'On hand' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      await expect(tabs.getByRole('link', { name: 'Movements' })).toBeVisible();
      await expect(
        page.getByRole('table', { name: 'Stock on hand' }).or(page.getByText('No stock yet')),
      ).toBeVisible();
      await page.getByRole('checkbox', { name: 'Only items with stock' }).click();
      await expect(page).toHaveURL(/[?&]onlyAvailable=false/);
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await page.setViewportSize({ width: 1280, height: 844 });
      await captureBoth(page, `s23-stock-${shortSha}`);
    });

    await test.step('open Movements and filter by Receipt', async () => {
      await page.getByRole('link', { name: 'Movements', exact: true }).click();
      await expect(page).toHaveURL(/\/inventory\/movements(\?|$)/);
      await expect(page.getByRole('heading', { level: 1, name: 'Movements' })).toBeVisible();
      await trigger(page, /type/i).click();
      await page.locator('[role="option"][data-key="receipt"]').click();
      await expect(page).toHaveURL(/[?&]movementType=receipt/);
      await page.keyboard.press('Escape');
      await expect(
        page
          .getByRole('table', { name: 'Stock movements' })
          .or(page.getByText('No movements in this period')),
      ).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await page.setViewportSize({ width: 1280, height: 844 });
      await captureBoth(page, `s23-movements-${shortSha}`);
    });
  } finally {
    await warehouse.context.close();
  }
});
