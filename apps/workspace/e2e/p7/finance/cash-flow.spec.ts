import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { ensureTrialBooks } from './books-helpers';

async function createAndActivateCashFlowLayout(page: Page): Promise<void> {
  const name = `QA Cash flow ${randomUUID().slice(0, 8)}`;
  const createForm = page
    .locator('form')
    .filter({ has: page.locator('input[name="kind"][value="cash_flow"]') });
  await createForm.getByLabel('Name', { exact: true }).fill(name);
  await createForm.getByRole('button', { name: 'New layout', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/report-layouts\?layout=[0-9a-f-]{36}$/i);
  await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  const row = page
    .getByRole('table', { name: 'Cash flow layouts' })
    .getByRole('row')
    .filter({ hasText: name });
  await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
}

test('finance reads the cash flow and the project profitability', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const { page } = finance;
    await ensureTrialBooks(page);
    await page.goto('/settings/report-layouts');
    await expect(page.getByRole('heading', { level: 1, name: 'Report layouts' })).toBeVisible();
    await createAndActivateCashFlowLayout(page);

    await page.goto('/accounting/reports');
    await expect(page.getByRole('link', { name: 'Cash flow', exact: true })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Project profitability', exact: true }),
    ).toBeVisible();

    await page.getByRole('link', { name: 'Cash flow', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Export CSV' })).toBeVisible();
    const cashFlow = page.getByRole('table', { name: 'Cash flow' });
    await expect(cashFlow.getByText('Net change in cash', { exact: true })).toBeVisible();
    const netChange = cashFlow
      .getByRole('row')
      .filter({ has: page.getByText('Net change in cash', { exact: true }) });
    const bankCash = cashFlow
      .getByRole('row')
      .filter({ has: page.getByText('Change in bank and cash', { exact: true }) });
    await expect(bankCash).toBeVisible();
    await expect(netChange.getByRole('cell').nth(1)).toHaveText(
      await bankCash.getByRole('cell').nth(1).innerText(),
    );

    await page.goto('/accounting/reports');
    await page.getByRole('link', { name: 'Project profitability', exact: true }).click();
    const projects = page.getByRole('table', { name: 'Project profitability' });
    for (const header of ['Project', 'Revenue', 'Direct cost', 'Margin']) {
      await expect(projects.getByRole('columnheader', { name: header, exact: true })).toBeVisible();
    }
  } finally {
    await finance.context.close();
  }
});
