// Inventory > Items and Settings > Item categories against the real stack: finance adds a category and a stock
// item, prices it, finds it and retires it; the sales persona sees the list but no way to change it.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, optionLabels, selectByLabel } from '../../helpers/select';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Six random upper-case letters or digits: QA repeats specs and nothing is ever deleted. */
function suffix(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

test('finance adds a category and a stock item, prices it, finds it and retires it', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const app = baseURL ?? 'https://app.localhost';
  const s = suffix();
  const categoryName = `E2E category ${s}`;
  const itemCode = `I${s}`;
  const itemName = `E2E item ${s}`;
  const finance = await signInAs(browser, app, 'finance');
  const { page } = finance;
  const itemHeading = page.getByRole('heading', { level: 1, name: `${itemCode} ${itemName}` });

  try {
    await test.step('add a category', async () => {
      await page.goto('/settings/inventory/categories');
      await expect(page.getByRole('heading', { level: 1, name: 'Item categories' })).toBeVisible();
      await page.getByRole('button', { name: 'Add category' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Code', { exact: true }).fill(`C${s}`);
      await dialog.getByLabel('Name', { exact: true }).fill(categoryName);
      await dialog.getByRole('button', { name: 'Save category' }).click();
      await expect(page.getByRole('row').filter({ hasText: categoryName })).toBeVisible();
    });

    await test.step('add a stock item in it', async () => {
      await page.goto('/inventory/items');
      await expect(page.getByRole('heading', { level: 1, name: 'Items' })).toBeVisible();
      await page.getByRole('link', { name: 'New item' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'New item' })).toBeVisible();
      await page.getByLabel('Code', { exact: true }).fill(itemCode);
      await page.getByLabel('Name', { exact: true }).fill(itemName);
      await chooseOption(selectByLabel(page, 'Type'), { label: 'Stock item' });
      const unit = selectByLabel(page, 'Unit');
      // The empty "Choose a unit" option is the placeholder of a required select, not a choice.
      const units = (await optionLabels(unit)).filter((label) => label !== 'Choose a unit');
      const first = units[0];
      expect(first, 'No unit in the QA tenant').toBeDefined();
      await chooseOption(unit, { label: new RegExp(`^${escapeRegExp(first ?? '')}$`) });
      await chooseOption(selectByLabel(page, 'Category'), { label: categoryName });
      await page.getByRole('button', { name: 'Save item' }).click();
      await expect(itemHeading).toBeVisible();
    });

    await test.step('price it', async () => {
      await page.getByRole('button', { name: 'Add price' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Price', { exact: true }).fill('1250.00');
      await dialog.getByRole('button', { name: 'Save price' }).click();
      const row = page.getByRole('row').filter({ hasText: 'NPR' });
      await expect(row).toBeVisible();
      await expect(row.getByText('In force')).toBeVisible();
    });

    await test.step('find it in the list', async () => {
      await page.goto('/inventory/items');
      await page.getByRole('searchbox', { name: 'Search items' }).fill(itemCode);
      await expect(page).toHaveURL(new RegExp(`q=${itemCode}`));
      const rows = page.getByRole('row').filter({ hasText: itemCode });
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText('1,250.00');
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await captureBoth(page, 's20-items-list');
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.getByRole('link', { name: itemCode, exact: true }).click();
      await expect(itemHeading).toBeVisible();
    });

    await test.step('retire it', async () => {
      await page.getByRole('button', { name: 'Retire', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .or(page.getByRole('dialog'))
        .getByRole('button', { name: 'Retire item' })
        .click();
      await expect(page.getByText('Retired', { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await captureBoth(page, 's20-item-page');
    });
  } finally {
    await finance.context.close();
  }
});

test('the sales persona sees items but no New item and no Add price', async ({
  browser,
  baseURL,
}) => {
  const app = baseURL ?? 'https://app.localhost';
  const sales = await signInAs(browser, app, 'sales');
  const { page } = sales;
  try {
    await page.goto('/inventory/items');
    await expect(page.getByRole('heading', { level: 1, name: 'Items' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'New item' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add price' })).toHaveCount(0);
    await page.goto('/settings/inventory/categories');
    await expect(page).not.toHaveURL(/categories/);
  } finally {
    await sales.context.close();
  }
});
