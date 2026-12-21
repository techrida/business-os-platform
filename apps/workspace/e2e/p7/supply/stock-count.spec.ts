// E1: a blind stock count creates one adjustment for its variance and ends in approval (unit S33).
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

test('a blind count entered at phone width ends in an adjustment waiting for approval', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(360_000);
  const app = baseURL ?? 'https://app.localhost';
  const tag = suffix();
  const warehouseCode = `E2E-${tag}`;
  const itemCode = `E2E-${tag}`;
  const itemName = `E2E count item ${tag}`;
  const categoryName = `E2E count category ${tag}`;
  const opened: Signed[] = [];

  try {
    const founder = await signInAs(browser, app, 'founder');
    opened.push(founder);
    await test.step('the founder creates a warehouse', async () => {
      const page = founder.page;
      await page.goto('/settings/inventory/warehouses');
      await page.getByRole('button', { name: 'Add warehouse', exact: true }).click();
      const warehouse = page.getByRole('dialog');
      await warehouse.getByLabel('Code', { exact: true }).fill(warehouseCode);
      await warehouse.getByLabel('Name', { exact: true }).fill('E2E count store');
      await warehouse.getByRole('button', { name: 'Save warehouse', exact: true }).click();
      await expect(page.getByRole('link', { name: warehouseCode, exact: true })).toBeVisible();
    });

    const accountant = await signInAs(browser, app, 'accountant');
    opened.push(accountant);
    const page = accountant.page;
    let unitLabel = '';
    await test.step('the accountant creates one stock item', async () => {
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

    let countUrl = '';
    let countNumber = '';
    await test.step('the accountant posts three units through the approved Found adjustment', async () => {
      await page.goto('/inventory/adjustments/new');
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
      await chooseOption(selectByLabel(page, 'Location'), { label: /MAIN|STORE1/ });
      await page.getByLabel('Quantity change').fill('3');
      await page.getByLabel('Unit value').fill('10.00');
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await page.waitForURL(/\/inventory\/adjustments\/[0-9a-f-]{36}$/);
      const adjustmentUrl = page.url();
      await page.getByLabel('File to attach').setInputFiles({
        name: `found-${tag}.pdf`,
        mimeType: 'application/pdf',
        buffer: minimalPdf('S33 opening stock'),
      });
      await expect(async () => {
        await page.reload();
        await expect(page.getByText('Checks passed', { exact: true }).first()).toBeVisible({
          timeout: 2_000,
        });
      }).toPass({ timeout: 90_000 });
      await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      const heading = page.getByRole('heading', { level: 1 });
      await expect(heading).toHaveText(/^Adjustment ADJ/);
      const adjustmentNumber = (await heading.innerText()).trim().replace(/^Adjustment\s+/, '');

      const finance = await signInAs(browser, app, 'finance');
      opened.push(finance);
      await approveFromInbox(finance.page, adjustmentNumber);
      const management = await signInAs(browser, app, 'management');
      opened.push(management);
      await approveFromInbox(management.page, adjustmentNumber);
      await page.goto(adjustmentUrl);
      await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
    });

    await test.step('the accountant starts a blind count of the warehouse', async () => {
      await page.goto('/inventory/counts/new');
      await chooseOption(selectByLabel(page, 'Warehouse'), {
        label: new RegExp(escapeRegExp(warehouseCode)),
      });
      await page.getByRole('radio', { name: 'Everything', exact: true }).click();
      const blind = page.getByRole('checkbox', { name: 'Hide the system quantity while counting' });
      if ((await blind.getAttribute('aria-checked')) !== 'true') await blind.click();
      await page.getByRole('button', { name: 'Create count', exact: true }).click();
      await page.waitForURL(/\/inventory\/counts\/[0-9a-f-]{36}$/);
      countUrl = page.url();
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      const heading = page.getByRole('heading', { level: 1 });
      await expect(heading).toHaveText(/^Count CNT-/);
      await expect(page.getByRole('heading', { name: 'Count lines', exact: true })).toBeVisible();
      countNumber = (await heading.innerText()).trim().replace(/^Count\s+/, '');
    });

    const warehouseStaff = await signInAs(browser, app, 'warehouse');
    opened.push(warehouseStaff);
    await test.step('the warehouse worker counts two on a phone and attaches the count sheet', async () => {
      const workerPage = warehouseStaff.page;
      await workerPage.setViewportSize({ width: 390, height: 844 });
      await workerPage.goto(countUrl);
      await expect(workerPage.getByText(/System quantity/)).toHaveCount(0);
      const quantity = workerPage.getByRole('spinbutton', {
        name: new RegExp(`^Counted ${escapeRegExp(itemCode)}`),
      });
      await quantity.fill('2');
      await workerPage.getByRole('button', { name: 'Save counts', exact: true }).click();
      await expect(workerPage.getByText('Counts saved', { exact: true })).toBeVisible();
      await workerPage.getByLabel('File to attach').setInputFiles({
        name: `count-sheet-${tag}.pdf`,
        mimeType: 'application/pdf',
        buffer: minimalPdf('S33 count sheet'),
      });
      await expect(workerPage.getByText(`count-sheet-${tag}.pdf`, { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await fits(workerPage);
      await workerPage.getByRole('button', { name: 'Submit', exact: true }).click();
      const dialog = workerPage.getByRole('dialog', { name: 'Submit this count?' });
      await dialog.getByRole('button', { name: 'Submit', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(workerPage.getByRole('button', { name: 'Submit', exact: true })).toBeHidden();
    });

    await test.step('the accountant reviews the variance into one waiting adjustment', async () => {
      const reviewButton = page.getByRole('button', { name: 'Review', exact: true });
      await expect(async () => {
        await page.goto(countUrl);
        await expect(page.getByText('Checks passed', { exact: true }).first()).toBeVisible({
          timeout: 2_000,
        });
        await expect(reviewButton).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 90_000 });
      await expect(page.getByText(itemCode, { exact: false }).first()).toBeVisible();
      await reviewButton.click();
      await expect(page.getByText('Adjustment waiting', { exact: true }).first()).toBeVisible();
      await expect(page.getByRole('link', { name: /^Adjustment ADJ-/ })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        new RegExp(`Count ${escapeRegExp(countNumber)}`),
      );
    });
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
