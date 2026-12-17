import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { chooseOption, selectByLabel } from '../../helpers/select';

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

async function createAndActivateLayout(
  page: Page,
  kind: 'profit_and_loss' | 'balance_sheet',
  title: string,
): Promise<void> {
  const name = `QA ${title} ${randomUUID().slice(0, 8)}`;
  const createForm = page
    .locator('form')
    .filter({ has: page.locator(`input[name="kind"][value="${kind}"]`) });
  await createForm.getByLabel('Name', { exact: true }).fill(name);
  await createForm.getByRole('button', { name: 'New layout', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/report-layouts\?layout=[0-9a-f-]{36}$/i);
  await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  const row = page
    .getByRole('table', { name: `${title} layouts` })
    .getByRole('row')
    .filter({ hasText: name });
  await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
}

async function previousPeriodId(page: Page, currentPeriodId: string): Promise<string> {
  const period = selectByLabel(page, 'Period');
  await period.click();
  const options = await page.getByRole('option').evaluateAll((items) =>
    items.map((item) => ({
      key: item.getAttribute('data-key') ?? '',
      label: item.textContent?.trim() ?? '',
    })),
  );
  await page.keyboard.press('Escape');

  const periods = options.flatMap((option) => {
    const match = /\((\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})\)$/.exec(option.label);
    return match && option.key !== '' && option.key !== '__empty__'
      ? [{ id: option.key, from: match[1]!, to: match[2]! }]
      : [];
  });
  const current = periods.find((item) => item.id === currentPeriodId);
  expect(current, 'the selected current period appears in the period picker').toBeDefined();
  const previous = periods
    .filter((item) => item.to < current!.from)
    .sort((a, b) => b.to.localeCompare(a.to))[0];
  expect(previous, 'a previous fiscal period is available for comparison').toBeDefined();
  return previous!.id;
}

test('management reads both statements with a comparison and drills to an account', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const base = baseURL ?? 'https://app.localhost';
  const invoiceId = process.env.BOS_E2E_INVOICE_ISSUED;
  expect(invoiceId, 'BOS_E2E_INVOICE_ISSUED is set by .github/qa/export-ids.sh').toMatch(
    /^[0-9a-f-]{36}$/i,
  );

  const finance = await signInAs(browser, base, 'finance');
  let invoiceNumber: string;
  try {
    const { page } = finance;
    await page.goto(`/invoices/${invoiceId}`);
    const invoiceHeading = page.getByRole('heading', { level: 1 });
    await expect(invoiceHeading).toContainText(/INV-/i);
    invoiceNumber = await invoiceHeading.innerText();
    expect(invoiceNumber).toMatch(/INV-/i);
    await ensureAccountingSetup(page);
    await page.goto('/settings/report-layouts');
    await expect(page.getByRole('heading', { level: 1, name: 'Report layouts' })).toBeVisible();
    await createAndActivateLayout(page, 'profit_and_loss', 'Profit and loss');
    await page.goto('/settings/report-layouts');
    await createAndActivateLayout(page, 'balance_sheet', 'Balance sheet');
  } finally {
    await finance.context.close();
  }

  const management = await signInAs(browser, base, 'management');
  try {
    const { page } = management;
    await page.goto('/accounting/reports');
    const profitAndLossLink = page.getByRole('link', { name: 'Profit and loss', exact: true });
    const balanceSheetLink = page.getByRole('link', { name: 'Balance sheet', exact: true });
    await expect(profitAndLossLink).toBeVisible();
    await expect(balanceSheetLink).toBeVisible();

    await profitAndLossLink.click();
    const currentPeriodId = await page.locator('input[name="period"]').inputValue();
    expect(currentPeriodId).toMatch(/^[0-9a-f-]{36}$/i);
    const comparePeriodId = await previousPeriodId(page, currentPeriodId);
    await chooseOption(selectByLabel(page, 'Compare with'), comparePeriodId);
    await expect(page).toHaveURL((url) => {
      const params = new URL(url).searchParams;
      return params.get('period') === currentPeriodId && params.get('compare') === comparePeriodId;
    });
    await page.getByRole('button', { name: 'Show', exact: true }).click();

    const profitTable = page.getByRole('table', { name: 'Profit and loss' });
    await expect(profitTable.getByRole('columnheader', { name: 'Comparison' })).toBeVisible();
    await expect(profitTable.getByText('Net profit', { exact: true })).toBeVisible();
    const income = profitTable
      .getByRole('row')
      .filter({ has: profitTable.getByText('Income', { exact: true }) });
    await income.getByText('Accounts', { exact: true }).click();
    const revenueAccount = income.getByRole('link').first();
    await expect(revenueAccount).toBeVisible();
    await revenueAccount.click();
    await expect(page).toHaveURL(/\/accounting\/accounts\/[0-9a-f-]{36}\?from=/i);
    const accountLedger = page.getByRole('table', { name: /^Account activity for / });
    await expect(accountLedger).toBeVisible();
    await expect(accountLedger.getByRole('row').filter({ hasText: invoiceNumber })).toBeVisible();

    await page.goto('/accounting/reports');
    await page.getByRole('link', { name: 'Balance sheet', exact: true }).click();
    await expect(page.getByText('The books are in trial. Figures can still change.')).toBeVisible();
    const balanceTable = page.getByRole('table', { name: 'Balance sheet' });
    const assets = balanceTable
      .getByRole('row')
      .filter({ has: balanceTable.getByText('Assets', { exact: true }) })
      .first();
    const totalLiabilitiesAndEquity = balanceTable
      .getByRole('row')
      .filter({ has: balanceTable.getByText('Total liabilities and equity', { exact: true }) });
    await expect(assets).toBeVisible();
    await expect(totalLiabilitiesAndEquity).toBeVisible();
    await expect(assets.getByRole('cell').nth(1)).toHaveText(
      await totalLiabilitiesAndEquity.getByRole('cell').nth(1).innerText(),
    );
  } finally {
    await management.context.close();
  }
});
