import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

const NO_ACCOUNTS = 'No accounts yet. Load the default chart or add the first account.';
const NO_FISCAL_YEAR = 'No fiscal year yet. Create the first one to date documents into periods.';

function kathmanduToday(): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

async function hasPeriodForDate(page: Page, date: string): Promise<boolean> {
  const ranges = await page
    .getByRole('table')
    .locator('tbody tr td:nth-child(2)')
    .allTextContents();
  return ranges.some((range) => {
    const match = /(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/.exec(range);
    return match !== null && match[1]! <= date && date <= match[2]!;
  });
}

async function ensureAccountingSetup(page: Page): Promise<void> {
  await page.goto('/accounting/accounts');
  await expect(page.getByRole('heading', { level: 1, name: 'Chart of accounts' })).toBeVisible();
  const emptyChart = page.getByRole('heading', { name: NO_ACCOUNTS });
  const chart = page.getByRole('table', { name: 'Chart of accounts' });
  await expect(emptyChart.or(chart)).toBeVisible();
  if (await emptyChart.isVisible()) {
    await page.getByRole('button', { name: 'Load default chart', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Load default chart', exact: true })
      .click();
    await expect(chart).toBeVisible();
  }

  await page.goto('/accounting/periods');
  await expect(page.getByRole('heading', { level: 1, name: 'Periods' })).toBeVisible();
  const noYear = page.getByRole('heading', { name: NO_FISCAL_YEAR });
  const periods = page.getByRole('table').first();
  await expect(noYear.or(periods)).toBeVisible();
  if ((await noYear.isVisible()) || !(await hasPeriodForDate(page, kathmanduToday()))) {
    await page.getByRole('button', { name: 'Create next fiscal year', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /^Create fiscal year/ });
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect
      .poll(() => hasPeriodForDate(page, kathmanduToday()), { timeout: 60_000 })
      .toBe(true);
  }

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
}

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
    await ensureAccountingSetup(page);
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
    const cashFlow = page.getByRole('table', { name: 'Cash flow' });
    await expect(cashFlow.getByText('Net change in cash', { exact: true })).toBeVisible();
    const netChange = cashFlow
      .getByRole('row')
      .filter({ has: cashFlow.getByText('Net change in cash', { exact: true }) });
    const bankCash = cashFlow
      .getByRole('row')
      .filter({ has: cashFlow.getByText('Change in bank and cash', { exact: true }) });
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
