// Commercial C13 against the real stack: a salesperson quotes one catalogue item and one free-text line on the same
// quotation, the item's values fill the line, and the saved draft is priced. Needs the QA stack and its fixture ids.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { chooseOption, optionLabels, selectByLabel } from '../../helpers/select';

const opportunityId = process.env['E2E_OPPORTUNITY_ID'] ?? '';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Six random upper-case letters or digits: QA repeats specs and nothing is ever deleted. */
function suffix(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

test('sales quotes one catalogue item and one free-text line', async ({ browser, baseURL }) => {
  // R-24: a missing id fails the test instead of skipping it.
  expect(opportunityId, 'E2E_OPPORTUNITY_ID is set by .github/qa/export-ids.sh').not.toBe('');
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const s = suffix();
  const itemCode = `I${s}`;
  const itemName = `E2E service ${s}`;

  const finance = await signInAs(browser, app, 'finance');
  try {
    await test.step('finance creates a priced service', async () => {
      await finance.page.goto('/inventory/items');
      await expect(finance.page.getByRole('heading', { level: 1, name: 'Items' })).toBeVisible();
      await finance.page.getByRole('link', { name: 'New item' }).click();
      await expect(finance.page.getByRole('heading', { level: 1, name: 'New item' })).toBeVisible();
      await finance.page.getByLabel('Code', { exact: true }).fill(itemCode);
      await finance.page.getByLabel('Name', { exact: true }).fill(itemName);
      await chooseOption(selectByLabel(finance.page, 'Type'), { label: 'Service' });
      const unit = selectByLabel(finance.page, 'Unit');
      // The empty "Choose a unit" option is the placeholder of a required select, not a choice.
      const units = (await optionLabels(unit)).filter((label) => label !== 'Choose a unit');
      const first = units[0];
      expect(first, 'No unit in the QA tenant').toBeDefined();
      await chooseOption(unit, { label: new RegExp(`^${escapeRegExp(first ?? '')}$`) });
      await finance.page.getByRole('button', { name: 'Save item' }).click();
      await expect(
        finance.page.getByRole('heading', { level: 1, name: `${itemCode} ${itemName}` }),
      ).toBeVisible();
      await finance.page.getByRole('button', { name: 'Add price' }).click();
      const priceDialog = finance.page.getByRole('dialog');
      await priceDialog.getByLabel('Price', { exact: true }).fill('1250.00');
      await priceDialog.getByRole('button', { name: 'Save price' }).click();
      await expect(finance.page.getByRole('row').filter({ hasText: 'NPR' })).toBeVisible();
    });
  } finally {
    await finance.context.close();
  }

  const sales = await signInAs(browser, app, 'sales');
  try {
    const { page } = sales;
    const add = page.getByRole('dialog', { name: 'Add line' });
    const lines = page.getByRole('table', { name: 'Quotation lines' });
    const totals = page.getByRole('complementary', { name: 'Totals' });

    await test.step('quote the item', async () => {
      // `another=1`: start a new quotation even if an earlier run left a draft on this opportunity.
      await page.goto(`/quotations/new?opportunityId=${opportunityId}&another=1`);
      await expect(page.getByRole('heading', { level: 1, name: 'New quotation' })).toBeVisible();
      await page.getByRole('button', { name: 'Add line', exact: true }).click();
      await expect(add).toBeVisible();
      await add.getByRole('combobox', { name: 'Item', exact: true }).fill(itemCode);
      const option = page.getByRole('option').filter({ hasText: `${itemCode} ${itemName}` });
      await expect(option).toBeVisible();
      await option.click();
      await expect(add.getByLabel('Title')).toHaveValue(itemName);
      await expect(add.getByRole('textbox', { name: /^Rate \(/ })).toHaveValue(/1,?250\.00/);
      const tax = selectByLabel(add, 'Tax code');
      if ((await tax.inputValue()) === '') await chooseOption(tax, { index: 0 });
      // The phone-width dialog fits without horizontal scrolling.
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await page.setViewportSize({ width: 1280, height: 900 });
      await add.getByRole('button', { name: 'Add line', exact: true }).click();
      await expect(lines.getByText(itemName, { exact: true })).toBeVisible();
    });

    await test.step('add a free-text line and save', async () => {
      await page.getByRole('button', { name: 'Add line', exact: true }).click();
      await expect(add).toBeVisible();
      await add.getByLabel('Title').fill('Site visit');
      await page.getByRole('option', { name: 'Add "Site visit"', exact: true }).click();
      await add.getByRole('spinbutton', { name: 'Quantity' }).fill('1');
      await add.getByRole('textbox', { name: /^Rate \(/ }).fill('500');
      await chooseOption(selectByLabel(add, 'Tax code'), { index: 0 });
      await add.getByRole('button', { name: 'Add line', exact: true }).click();
      await expect(lines.getByText('Site visit', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await expect(page).toHaveURL(/\/quotations\/[^/]+\/edit\?saved=1/);
      await expect(lines.getByText(itemName, { exact: true })).toBeVisible();
      await expect(lines.getByText('Site visit', { exact: true })).toBeVisible();
      await expect(totals.getByText('Grand total', { exact: true })).toBeVisible();
      await expect(totals.getByText('Save the draft to see the totals.')).toHaveCount(0);
    });
  } finally {
    await sales.context.close();
  }
});
