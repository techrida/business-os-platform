// E1: an accountant's stock adjustment changes stock only after Finance and Management approve (unit S32).
import { expect, test, type Page } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, optionLabels, selectByLabel } from '../../helpers/select';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function suffix(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

async function approveFromInbox(page: Page, number: string): Promise<void> {
  await page.goto(`/inbox?q=${encodeURIComponent(number)}`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByText(number, { exact: false }).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByText(number, { exact: false }).first().click();
  await page.waitForURL(/\/inbox\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve request' });
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.waitForURL(/\/inbox\?decided=approve/, { timeout: 30_000 });
}

test('an accountant adjustment changes stock only after Finance and Management approve', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const app = baseURL ?? 'https://app.localhost';
  const tag = suffix();
  const warehouseCode = `E2E-${tag}`;
  const itemCode = `E2E-${tag}`;
  const itemName = `E2E adjustment item ${tag}`;
  const categoryName = `E2E adjustment category ${tag}`;
  const filename = `adjustment-${tag}.pdf`;
  const opened: Signed[] = [];

  try {
    const founder = await signInAs(browser, app, 'founder');
    opened.push(founder);
    await test.step('the founder creates a warehouse with one storage location', async () => {
      const page = founder.page;
      await page.goto('/settings/inventory/warehouses');
      await page.getByRole('button', { name: 'Add warehouse', exact: true }).click();
      const warehouse = page.getByRole('dialog');
      await warehouse.getByLabel('Code', { exact: true }).fill(warehouseCode);
      await warehouse.getByLabel('Name', { exact: true }).fill('E2E adjustment store');
      await warehouse.getByRole('button', { name: 'Save warehouse', exact: true }).click();
      await expect(page.getByRole('link', { name: warehouseCode, exact: true })).toBeVisible();
      await page.getByRole('link', { name: warehouseCode, exact: true }).click();
      await page.getByRole('button', { name: 'Add location', exact: true }).click();
      const location = page.getByRole('dialog');
      await location.getByLabel('Code', { exact: true }).fill('STORE1');
      await location.getByLabel('Name', { exact: true }).fill('Shelf 1');
      await location.getByRole('button', { name: 'Save location', exact: true }).click();
      await expect(
        page.getByRole('table', { name: 'Locations of this warehouse' }).getByRole('row').filter({
          hasText: 'STORE1',
        }),
      ).toBeVisible();
    });

    const accountant = await signInAs(browser, app, 'accountant');
    opened.push(accountant);
    const page = accountant.page;
    let unitLabel = '';
    await test.step('the accountant creates the item', async () => {
      await page.goto('/settings/inventory/categories');
      await page.getByRole('button', { name: 'Add category', exact: true }).click();
      const category = page.getByRole('dialog');
      await category.getByLabel('Code', { exact: true }).fill(`C-${tag}`);
      await category.getByLabel('Name', { exact: true }).fill(categoryName);
      await category.getByRole('button', { name: 'Save category', exact: true }).click();
      await expect(page.getByRole('row').filter({ hasText: categoryName })).toBeVisible();

      await page.goto('/inventory/items');
      await page.getByRole('link', { name: 'New item', exact: true }).click();
      await page.getByLabel('Code', { exact: true }).fill(itemCode);
      await page.getByLabel('Name', { exact: true }).fill(itemName);
      await chooseOption(selectByLabel(page, 'Type'), { label: 'Stock item' });
      const unit = selectByLabel(page, 'Unit');
      unitLabel = (await optionLabels(unit)).find((label) => label !== 'Choose a unit') ?? '';
      expect(unitLabel, 'No unit in the QA tenant').not.toBe('');
      await chooseOption(unit, { label: new RegExp(`^${escapeRegExp(unitLabel)}$`) });
      await chooseOption(selectByLabel(page, 'Category'), { label: categoryName });
      await page.getByRole('button', { name: 'Save item', exact: true }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: `${itemCode} ${itemName}` }),
      ).toBeVisible();
    });

    let adjustmentUrl = '';
    let number = '';
    await test.step('the accountant saves a draft, attaches evidence and submits', async () => {
      await page.goto('/inventory/adjustments/new');
      await expect(page.getByRole('heading', { level: 1, name: 'New adjustment' })).toBeVisible();
      await chooseOption(selectByLabel(page, 'Reason'), { label: 'Found' });
      await chooseOption(selectByLabel(page, 'Warehouse'), {
        label: new RegExp(escapeRegExp(warehouseCode)),
      });
      await page.getByRole('combobox', { name: /^Item/ }).fill(itemCode);
      await page
        .getByRole('option', {
          name: new RegExp(`${escapeRegExp(itemCode)} ${escapeRegExp(itemName)}`),
        })
        .click();
      await chooseOption(selectByLabel(page, 'Location'), { label: /STORE1|MAIN/ });
      await page.getByLabel('Quantity change').fill('3');
      await page.getByLabel('Unit value').fill('10.00');
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await page.waitForURL(/\/inventory\/adjustments\/[0-9a-f-]{36}$/);
      adjustmentUrl = page.url();
      await expect(page.getByRole('heading', { level: 1, name: 'Draft adjustment' })).toBeVisible();

      await page.getByLabel('File to attach').setInputFiles({
        name: filename,
        mimeType: 'application/pdf',
        buffer: minimalPdf('S32 adjustment evidence'),
      });
      const files = page.getByRole('list', { name: 'Files of the adjustment' });
      await expect(files.getByText(filename)).toBeVisible({ timeout: 30_000 });
      await expect(async () => {
        await page.reload();
        await expect(files.getByText('Checks passed')).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 90_000 });

      await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Adjustment ADJ/);
      number = (await page.getByRole('heading', { level: 1 }).innerText())
        .trim()
        .replace(/^Adjustment\s+/, '');
      await expect(page.getByText('Waiting for approval', { exact: true }).first()).toBeVisible();
    });

    const stockRow = () =>
      page
        .getByRole('table', { name: 'Stock on hand' })
        .getByRole('row')
        .filter({ hasText: itemCode });

    await test.step('Finance approves; stock is still unchanged', async () => {
      const finance = await signInAs(browser, app, 'finance');
      opened.push(finance);
      await approveFromInbox(finance.page, number);

      await page.goto(adjustmentUrl);
      await expect(page.getByText('Waiting for approval', { exact: true }).first()).toBeVisible();
      await page.goto(`/inventory/stock?q=${encodeURIComponent(itemCode)}`);
      await expect(stockRow()).toHaveCount(0);
    });

    await test.step('Management approves and the stock shows 3', async () => {
      const management = await signInAs(browser, app, 'management');
      opened.push(management);
      await approveFromInbox(management.page, number);

      await page.goto(adjustmentUrl);
      await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
      await page.goto(`/inventory/stock?q=${encodeURIComponent(itemCode)}`);
      const row = stockRow();
      await expect(row).toBeVisible();
      await expect(row).toContainText(`3 ${unitLabel}`);
    });

    await test.step('the detail page fits a 390 px phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(adjustmentUrl);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await fits(page);
    });
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
