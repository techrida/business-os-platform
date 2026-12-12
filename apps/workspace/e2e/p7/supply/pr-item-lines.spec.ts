// S25: purchase request lines can name a catalogue item. The picker fills an empty description from the item's
// name and its unit, the saved request shows the item code, and a free-text line beside it keeps its own words.
// Against the real stack (QA exports the ids).
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { chooseOption, optionLabels, selectByLabel, selectByName } from '../../helpers/select';

const DEPARTMENT = process.env.BOS_E2E_DEPARTMENT_ID ?? '';
const COST_CENTER = process.env.BOS_E2E_COST_CENTER_ID ?? '';

/** Six random upper-case letters or digits: QA repeats specs and nothing is ever deleted. */
function suffix(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

test('procurement links a catalogue item on a request line', async ({ browser, baseURL }) => {
  expect(DEPARTMENT, 'BOS_E2E_DEPARTMENT_ID is set by .github/qa/export-ids.sh').not.toBe('');
  expect(COST_CENTER, 'BOS_E2E_COST_CENTER_ID is set by .github/qa/export-ids.sh').not.toBe('');
  test.setTimeout(180_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const s = suffix();
  const categoryName = `E2E category ${s}`;
  const itemCode = `I${s}`;
  const itemName = `E2E item ${s}`;
  const freeText = `E2E free line ${s}`;
  const opened: Signed[] = [];
  let unitLabel = '';

  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const { page } = founder;

    await test.step('add a category and a stock item', async () => {
      await page.goto('/settings/inventory/categories');
      await page.getByRole('button', { name: 'Add category' }).click();
      const category = page.getByRole('dialog');
      await category.getByLabel('Code', { exact: true }).fill(`C${s}`);
      await category.getByLabel('Name', { exact: true }).fill(categoryName);
      await category.getByRole('button', { name: 'Save category' }).click();
      await expect(page.getByRole('row').filter({ hasText: categoryName })).toBeVisible();

      await page.goto('/inventory/items');
      await page.getByRole('link', { name: 'New item' }).click();
      await page.getByLabel('Code', { exact: true }).fill(itemCode);
      await page.getByLabel('Name', { exact: true }).fill(itemName);
      await chooseOption(selectByLabel(page, 'Type'), { label: 'Stock item' });
      const unit = selectByLabel(page, 'Unit');
      // The empty "Choose a unit" option is the placeholder of a required select, not a choice.
      const units = (await optionLabels(unit)).filter((label) => label !== 'Choose a unit');
      const first = units[0];
      expect(first, 'No unit in the QA tenant').toBeDefined();
      unitLabel = first ?? '';
      // A unit option's label is its code, which is unique in the tenant.
      await chooseOption(unit, { label: unitLabel });
      await chooseOption(selectByLabel(page, 'Category'), { label: categoryName });
      await page.getByRole('button', { name: 'Save item' }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: `${itemCode} ${itemName}` }),
      ).toBeVisible();
    });

    await test.step('link the item on a request line', async () => {
      await page.goto('/procurement/requests/new');
      await page.waitForLoadState('networkidle');
      await fillDateField(page, 'Needed by', '2026-12-31');
      await chooseOption(selectByName(page, 'departmentId'), DEPARTMENT);
      await chooseOption(selectByName(page, 'costCenterId'), COST_CENTER);
      await page.getByLabel('Budget code').fill('E2E-26');
      await page.getByLabel('Why is this needed?').fill(`E2E item line ${s}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await page.setViewportSize({ width: 1280, height: 844 });

      // The item field is the shared search-as-you-type combobox: type, wait for the match, click it.
      await page.getByRole('combobox', { name: 'Item' }).fill(itemCode);
      const option = page.getByRole('option').filter({ hasText: `${itemCode} ${itemName}` });
      await expect(option).toBeVisible();
      await option.first().click();

      await expect(page.getByLabel('Description')).toHaveValue(itemName);
      await expect(page.getByLabel('Unit', { exact: true })).toHaveValue(unitLabel);
      await page.getByLabel('Quantity', { exact: true }).first().fill('2');
      await page
        .getByLabel(/Estimated unit price/)
        .first()
        .fill('100.00');
      await page.getByRole('button', { name: 'Save draft' }).click();
      await expect(page).toHaveURL(/\/procurement\/requests\/[0-9a-f-]{36}\?created=1/);
      await expect(page.getByText(`Item ${itemCode}`)).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
    });

    await test.step('add a free-text line beside it and save', async () => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.getByRole('link', { name: 'Edit request' }).click();

      // The linked line comes back with its item, its description and the item's unit.
      await expect(page.locator('input[type="hidden"][name="lines.0.itemId"]')).not.toHaveValue('');
      await expect(page.getByText(`Linked item: ${itemCode}`)).toBeVisible();
      await expect(page.getByLabel('Description').nth(0)).toHaveValue(itemName);
      await expect(page.getByLabel('Unit', { exact: true }).nth(0)).toHaveValue(unitLabel);

      await page.getByRole('button', { name: 'Add items' }).click();
      await page.getByLabel('Description').nth(1).fill(freeText);
      await page.getByLabel('Unit', { exact: true }).nth(1).fill('box');
      await page.getByLabel('Quantity', { exact: true }).nth(1).fill('3');
      await page
        .getByLabel(/Estimated unit price/)
        .nth(1)
        .fill('50.00');
      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(page).toHaveURL(/\/procurement\/requests\/[0-9a-f-]{36}\?saved=1/);

      // The detail shows the linked code and the free line's own words and unit.
      await expect(page.getByText(`Item ${itemCode}`)).toBeVisible();
      await expect(page.getByText(freeText)).toBeVisible();
      await expect(page.getByText('3 box')).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
    });

    await test.step('reopen it as the same founder: both lines kept what they had', async () => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.getByRole('link', { name: 'Edit request' }).click();
      await expect(page.locator('input[type="hidden"][name="lines.0.itemId"]')).not.toHaveValue('');
      await expect(page.getByText(`Linked item: ${itemCode}`)).toBeVisible();
      await expect(page.getByLabel('Description').nth(0)).toHaveValue(itemName);
      await expect(page.getByLabel('Unit', { exact: true }).nth(0)).toHaveValue(unitLabel);
      await expect(page.getByLabel('Description').nth(1)).toHaveValue(freeText);
      await expect(page.getByLabel('Unit', { exact: true }).nth(1)).toHaveValue('box');
    });
  } finally {
    await Promise.all(opened.map((saved) => saved.context.close()));
  }
});
