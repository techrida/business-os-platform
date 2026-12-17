import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { expect, test } from '@playwright/test';

import { fits } from '../../helpers/p5-project';
import { signInAs } from '../../helpers/memo-flow';
import { chooseOption, selectByLabel } from '../../helpers/select';
import { fillDateField } from '../../helpers/date-fields';

const HEADER = 'side,party_code,document_number,document_date,due_date,currency,amount,fx_rate';
const VALID_ROWS = [
  'receivable,C-001,OPEN-AR-1,2026-06-01,,NPR,1000.00,',
  'payable,V-001,OPEN-AP-1,2026-06-02,,NPR,2000.00,',
];

test('enter opening balances and import open items', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const { page } = finance;
    await page.goto('/accounting/books');
    await expect(page.getByRole('heading', { level: 1, name: 'Books' })).toBeVisible();
    if (await page.getByText('Setup', { exact: true }).isVisible()) {
      await page.getByRole('button', { name: 'Start trial', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Start trial', exact: true })
        .click();
    }
    await expect(page.getByText('Trial', { exact: true })).toBeVisible({ timeout: 120_000 });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog');
    await fillDateField(page, 'Books start date', '2026-07-17');
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('2026-07-17', { exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Opening balances', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Opening balances' })).toBeVisible();
    const account = page.getByRole('combobox', { name: 'Account', exact: true });
    await account.nth(0).click();
    await account.nth(0).fill('1000');
    await page.getByRole('option', { name: /1000/ }).first().click();
    await account.nth(1).click();
    await account.nth(1).fill('3000');
    await page.getByRole('option', { name: /3000/ }).first().click();
    await chooseOption(selectByLabel(page, 'Debit or credit').nth(1), 'credit');
    await page.getByLabel('Amount (NPR)', { exact: true }).nth(0).fill('50000');
    await page.getByLabel('Amount (NPR)', { exact: true }).nth(1).fill('50000');
    await page.getByRole('button', { name: 'Save the opening journal', exact: true }).click();
    await expect(page.getByText(/Opening journal .*Draft/)).toBeVisible();
    await page.getByRole('button', { name: 'Submit the opening journal', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByText(/Waiting for approval/)).toBeVisible();

    const fixture = await readFile(
      resolve(process.cwd(), 'e2e/p7/finance/fixtures/opening-items.csv'),
      'utf8',
    );
    await page.locator('input[type="file"][name="file"]').setInputFiles({
      name: 'opening-items.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(fixture),
    });
    await page.getByRole('button', { name: 'Check the file', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Problem', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '4', exact: true })).toBeVisible();

    await page.locator('input[type="file"][name="file"]').setInputFiles({
      name: 'opening-items-fixed.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`${HEADER}\n${VALID_ROWS.join('\n')}\n`),
    });
    await page.getByRole('button', { name: 'Check the file', exact: true }).click();
    await page.getByRole('button', { name: 'Commit the import', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Commit the import', exact: true })
      .click();
    await expect(page.getByText(/Imported 2 items/)).toBeVisible();
    await expect(
      page
        .getByText('Receivables not yet in the books (NPR)', { exact: true })
        .locator('..')
        .getByText('0.00', { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByText('Payables not yet in the books (NPR)', { exact: true })
        .locator('..')
        .getByText('0.00', { exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await finance.context.close();
  }
});
