import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const FIXTURE = resolve(process.cwd(), 'e2e/p7/finance/fixtures/statement.csv');

async function uploadStatement(page: Page): Promise<void> {
  const upload = page.locator('form').filter({ has: page.getByLabel('Statement file (CSV)') });
  await upload.getByLabel('Statement file (CSV)', { exact: true }).setInputFiles(FIXTURE);
  await upload.getByRole('button', { name: 'Upload', exact: true }).click();
}

test('B1 an accountant maps the columns, previews a file with duplicates and imports it', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const base = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, base, 'accountant');
  try {
    await page.goto('/accounting/bank/statements');
    await expect(page.getByRole('heading', { level: 1, name: 'Statement import' })).toBeVisible();

    await chooseOption(selectByLabel(page, 'Bank account'), { index: 0 });
    await page.getByRole('button', { name: 'Import statement', exact: true }).click();
    await expect(page).toHaveURL(/\/accounting\/bank\/[0-9a-f-]{36}\/import$/i);
    const accountId = /\/accounting\/bank\/([0-9a-f-]{36})\/import/i.exec(page.url())?.[1];
    expect(accountId, 'the import page carries the account id').toBeTruthy();

    const dateColumn = page.getByLabel('Date column', { exact: true });
    const changeColumns = page.getByRole('link', { name: 'Change the columns', exact: true });
    await expect
      .poll(async () => (await dateColumn.isVisible()) || (await changeColumns.isVisible()))
      .toBe(true);
    if (!(await dateColumn.isVisible())) {
      await changeColumns.click();
    }
    const columnForm = page
      .locator('form')
      .filter({ has: page.getByLabel('Date column', { exact: true }) });
    await expect(columnForm).toBeVisible();
    await chooseOption(selectByLabel(columnForm, 'Date format'), 'DD/MM/YYYY');
    await columnForm
      .getByRole('radio', { name: 'Money out and money in in two columns', exact: true })
      .click();
    await columnForm.getByLabel('Date column', { exact: true }).fill('1');
    await columnForm.getByLabel('Description column', { exact: true }).fill('2');
    await columnForm.getByLabel('Money out column', { exact: true }).fill('3');
    await columnForm.getByLabel('Money in column', { exact: true }).fill('4');
    await columnForm.getByLabel('Balance column', { exact: true }).fill('5');
    await capture(page, 'f18-column-mapping');
    await columnForm.getByRole('button', { name: 'Save columns', exact: true }).click();

    await expect(page.getByLabel('Statement file (CSV)', { exact: true })).toBeVisible();
    await uploadStatement(page);

    const lines = page.getByRole('table', { name: 'Statement lines' });
    await expect(lines).toBeVisible();
    await expect(lines.getByText('New', { exact: true })).toHaveCount(4);
    await capture(page, 'f18-preview-new');

    const importedText = page.getByText('4 lines imported, 0 duplicates skipped.');
    await expect
      .poll(
        async () => {
          const button = page.getByRole('button', { name: 'Import', exact: true });
          if (await button.isVisible()) {
            await button.click();
            await page.waitForTimeout(1000);
          }
          return importedText.isVisible().catch(() => false);
        },
        { timeout: 45_000, intervals: [2_000] },
      )
      .toBe(true);
    await capture(page, 'f18-imported');

    await page.goto(`/accounting/bank/${accountId}/import`);
    await uploadStatement(page);
    await expect(lines).toBeVisible();
    await expect(lines.getByText('Duplicate', { exact: true })).toHaveCount(4);
    await capture(page, 'f18-preview-duplicates');

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await capture(page, 'f18-preview-duplicates');
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/accounting/bank/${accountId}/import$`, 'i'));
    await expect(page.getByLabel('Statement file (CSV)', { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});
