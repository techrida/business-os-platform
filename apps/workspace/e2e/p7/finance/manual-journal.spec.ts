import { expect, test } from '@playwright/test';

import { captureBoth, fits } from '../../helpers/p5-project';
import { signInAs } from '../../helpers/memo-flow';
import { chooseOption, selectByLabel } from '../../helpers/select';
import { fillDateField } from '../../helpers/date-fields';
import { ensureDefaultChart } from './books-helpers';

test('an accountant drafts a journal, sees the totals and an unbalanced submit is refused', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, app, 'finance');
  try {
    await ensureDefaultChart(finance.page);
  } finally {
    await finance.context.close();
  }
  const accountant = await signInAs(browser, app, 'accountant');
  try {
    const { page } = accountant;
    await page.goto('/accounting/manual-journals');
    await expect(page.getByRole('heading', { level: 1, name: 'Manual journals' })).toBeVisible();
    await captureBoth(page, 'f10-manual-journal-list');

    await page.locator('a[href="/accounting/manual-journals/new"]').first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'New manual journal' })).toBeVisible();
    await chooseOption(selectByLabel(page, 'Kind'), 'adjustment');
    await fillDateField(page, 'Journal date', '2026-12-01');
    await page.getByLabel('Memo', { exact: true }).first().fill('Test accrual');

    const account = page.getByRole('combobox', { name: 'Account', exact: true });
    await account.nth(0).click();
    await account.nth(0).fill('6010');
    await page.getByRole('option', { name: /6010 Salaries and wages/ }).click();
    await account.nth(1).click();
    await account.nth(1).fill('4010');
    await page.getByRole('option', { name: /4010 Sales of goods/ }).click();
    await chooseOption(selectByLabel(page, 'Debit or credit').nth(1), 'credit');
    await page.getByLabel('Amount', { exact: true }).nth(0).fill('1000');
    await page.getByLabel('Amount', { exact: true }).nth(1).fill('900');
    await expect(page.getByText('100.00 NPR', { exact: true })).toBeVisible();
    await captureBoth(page, 'f10-manual-journal-form');

    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page).toHaveURL(/\/accounting\/manual-journals\/[0-9a-f-]{36}$/i);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Manual journal', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeVisible();
    await captureBoth(page, 'f10-manual-journal-detail');
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Debits and credits must be equal');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await accountant.context.close();
  }

  const sales = await signInAs(browser, app, 'sales');
  try {
    await sales.page.goto('/accounting/manual-journals');
    await expect(
      sales.page.getByRole('link', { name: 'Manual journals', exact: true }),
    ).toHaveCount(0);
  } finally {
    await sales.context.close();
  }
});
