// S36: a low-stock rule opens one alert, notifies Procurement, and raises a draft purchase request.
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, optionLabels, selectByLabel } from '../../helpers/select';

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

function suffix(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

function dateInThirtyDays(): string {
  const date = new Date();
  date.setDate(date.getDate() + 30);
  return date.toISOString().slice(0, 10);
}

test('procurement sets a minimum, gets one notice and raises a request from the reorder alert', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const app = baseURL ?? 'https://app.localhost';
  const tag = suffix();
  const warehouseCode = `W${tag}`;
  const categoryName = `E2E reorder category ${tag}`;
  const itemCode = `I${tag}`;
  const itemName = `E2E reorder item ${tag}`;
  const opened: Signed[] = [];

  try {
    const founder = await signInAs(browser, app, 'founder');
    opened.push(founder);
    await founder.page.goto('/settings/inventory/warehouses');
    await founder.page.getByRole('button', { name: 'Add warehouse' }).click();
    const warehouse = founder.page.getByRole('dialog');
    await warehouse.getByLabel('Code', { exact: true }).fill(warehouseCode);
    await warehouse.getByLabel('Name', { exact: true }).fill('E2E reorder store');
    await warehouse.getByRole('button', { name: 'Save warehouse' }).click();
    await expect(founder.page.getByRole('row').filter({ hasText: warehouseCode })).toBeVisible();

    const finance = await signInAs(browser, app, 'finance');
    opened.push(finance);
    await finance.page.goto('/settings/inventory/categories');
    await finance.page.getByRole('button', { name: 'Add category' }).click();
    const category = finance.page.getByRole('dialog');
    await category.getByLabel('Code', { exact: true }).fill(`C${tag}`);
    await category.getByLabel('Name', { exact: true }).fill(categoryName);
    await category.getByRole('button', { name: 'Save category' }).click();
    await expect(finance.page.getByRole('row').filter({ hasText: categoryName })).toBeVisible();

    await finance.page.goto('/inventory/items');
    await finance.page.getByRole('link', { name: 'New item' }).click();
    await finance.page.getByLabel('Code', { exact: true }).fill(itemCode);
    await finance.page.getByLabel('Name', { exact: true }).fill(itemName);
    await chooseOption(selectByLabel(finance.page, 'Type'), { label: 'Stock item' });
    const unit = selectByLabel(finance.page, 'Unit');
    const unitLabels = (await optionLabels(unit)).filter((label) => label !== 'Choose a unit');
    expect(unitLabels[0], 'No unit in the QA tenant').toBeDefined();
    await chooseOption(unit, {
      label: new RegExp(`^${unitLabels[0]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    });
    await chooseOption(selectByLabel(finance.page, 'Category'), { label: categoryName });
    await finance.page.getByRole('button', { name: 'Save item' }).click();
    await expect(
      finance.page.getByRole('heading', { level: 1, name: `${itemCode} ${itemName}` }),
    ).toBeVisible();

    const procurement = await signInAs(browser, app, 'procurement');
    opened.push(procurement);
    const page = procurement.page;
    await page.goto('/inventory/reorder');
    await expect(page.getByRole('heading', { name: 'Reorder', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add rule' }).click();
    const rule = page.getByRole('dialog');
    const itemPicker = rule.getByRole('combobox', { name: 'Item' });
    await itemPicker.fill(itemCode);
    await rule
      .getByRole('option')
      .filter({ hasText: `${itemCode} ${itemName}` })
      .click();
    await chooseOption(selectByLabel(rule, 'Warehouse'), {
      label: new RegExp(`^${warehouseCode} `),
    });
    await rule.getByLabel('Minimum', { exact: true }).fill('5');
    await rule.getByLabel('Reorder quantity', { exact: true }).fill('10');
    await rule.getByRole('button', { name: 'Save rule' }).click();

    const alertTable = page.getByRole('table', { name: 'Reorder alerts' });
    const alertRow = alertTable.getByRole('row').filter({ hasText: itemCode });
    await expect(alertRow).toBeVisible();
    await expect(alertRow).toContainText('0');
    const bell = page.getByRole('button', { name: /^Notifications/ });
    await bell.click();
    const notices = page
      .getByRole('region', { name: 'Notifications panel' })
      .getByRole('listitem')
      .filter({ hasText: `${itemCode} is at or below its minimum` });
    await expect(notices).toHaveCount(1);
    await expect(notices).toContainText(itemCode);

    await page.reload();
    await expect(
      page
        .getByRole('table', { name: 'Reorder alerts' })
        .getByRole('row')
        .filter({ hasText: itemCode }),
    ).toHaveCount(1);
    await page.getByRole('button', { name: 'Raise purchase request' }).click();
    const raise = page.getByRole('dialog');
    await fillDateField(page, 'Needed by', dateInThirtyDays());
    const department = selectByLabel(raise, 'Department');
    const departmentLabels = (await optionLabels(department)).filter(
      (label) => label !== 'Choose a department',
    );
    expect(departmentLabels[0], 'No department in the QA tenant').toBeDefined();
    await chooseOption(department, { label: departmentLabels[0]! });
    const costCenter = selectByLabel(raise, 'Cost centre');
    const costCenterLabels = (await optionLabels(costCenter)).filter(
      (label) => label !== 'Choose a cost centre',
    );
    expect(costCenterLabels[0], 'No active cost centre in the QA tenant').toBeDefined();
    await chooseOption(costCenter, { label: costCenterLabels[0]! });
    await raise.getByLabel('Budget code', { exact: true }).fill(`E2E-${tag}`);
    await raise.getByLabel('Estimated unit price', { exact: true }).fill('100');
    await raise.getByRole('button', { name: 'Create request' }).click();
    await expect(page).toHaveURL(/\/procurement\/requests\/[0-9a-f-]{36}$/);
    await expect(page.getByText(`Item ${itemCode}`, { exact: false })).toBeVisible();

    await page.goto('/inventory/reorder');
    await expect(
      page
        .getByRole('table', { name: 'Reorder alerts' })
        .getByRole('row')
        .filter({ hasText: itemCode }),
    ).toContainText('Draft request');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    await captureBoth(page, `s36-reorder-${shortSha}-${tag}`);
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
