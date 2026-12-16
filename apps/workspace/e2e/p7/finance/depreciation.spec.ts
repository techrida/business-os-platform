import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

interface OpenPeriod {
  name: string;
  startDate: string;
  endDate: string;
}

function kathmanduToday(): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

async function firstUsablePeriod(page: Page): Promise<OpenPeriod> {
  const today = kathmanduToday();
  await page.goto('/accounting/periods');
  let tables = page.getByRole('table', { name: /Periods of fiscal year/ });
  if ((await tables.count()) === 0) {
    await page.getByRole('button', { name: 'Create next fiscal year', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Create fiscal year/ });
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('Fiscal year created');
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await page.reload();
    tables = page.getByRole('table', { name: /Periods of fiscal year/ });
  }

  const candidates: OpenPeriod[] = [];
  for (let tableIndex = 0; tableIndex < (await tables.count()); tableIndex += 1) {
    const rows = tables.nth(tableIndex).getByRole('row');
    for (let rowIndex = 1; rowIndex < (await rows.count()); rowIndex += 1) {
      const cells = await rows.nth(rowIndex).getByRole('cell').allInnerTexts();
      const dates = /^(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$/.exec(cells[1]?.trim() ?? '');
      if (cells[2]?.trim() === 'Open' && dates && dates[1]! <= today && dates[2]! < today) {
        candidates.push({ name: cells[0]!.trim(), startDate: dates[1]!, endDate: dates[2]! });
      }
    }
  }
  candidates.sort((left, right) => left.startDate.localeCompare(right.startDate));
  const period = candidates[0];
  if (!period) {
    throw new Error('The QA entity needs an open period that ended before today for F24 disposal.');
  }
  return period;
}

async function ensureDefaultChart(page: Page, finance2: Page): Promise<void> {
  await page.goto('/accounting/accounts');
  const load = page.getByRole('button', { name: 'Load default chart', exact: true });
  if (await load.isVisible().catch(() => false)) {
    await load.click();
    const dialog = page.getByRole('dialog', { name: 'Load the default chart' });
    await dialog.getByRole('button', { name: 'Load default chart', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText(
      /Default chart loaded|Sent for approval/,
    );
    if (
      await dialog
        .getByRole('status')
        .innerText()
        .then((text) => text.includes('Sent for approval'))
    ) {
      const change = page
        .getByRole('link')
        .filter({ hasText: /default chart/i })
        .last();
      await expect(change).toBeVisible();
      await approveConfigChange(page, finance2, (await change.getAttribute('href'))!);
    }
    if (await dialog.getByRole('button', { name: 'Done', exact: true }).isVisible()) {
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    }
  }
  await expect(page.getByRole('table', { name: 'Chart of accounts' })).toBeVisible();
}

async function ensureTrialBooks(page: Page): Promise<void> {
  await page.goto('/accounting/books');
  const start = page.getByRole('button', { name: 'Start trial', exact: true });
  if (await start.isVisible().catch(() => false)) {
    await start.click();
    const dialog = page.getByRole('dialog', { name: 'Start the trial' });
    await dialog.getByRole('button', { name: 'Start trial', exact: true }).click();
  }
  await expect(page.getByText('Trial', { exact: true })).toBeVisible({ timeout: 120_000 });
}

async function approveConfigChange(page: Page, finance2: Page, link: string): Promise<void> {
  await finance2.goto(link);
  await finance2.getByRole('button', { name: 'Approve', exact: true }).click();
  const dialog = finance2.getByRole('dialog', { name: 'Approve request' });
  await dialog.getByPlaceholder('Anything the requester should know').fill('F24 browser setup');
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await finance2.waitForURL(/\/inbox\?decided=approve/);
  await page.reload();
}

test('finance runs depreciation and disposes of an asset', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const origin = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, origin, 'finance');
  const finance2 = await signInAs(browser, origin, 'finance2');
  try {
    const { page } = finance;
    const period = await firstUsablePeriod(page);
    await ensureDefaultChart(page, finance2.page);

    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const className = `F24 QA ${suffix}`;
    const assetName = `F24 depreciation asset ${suffix}`;
    await page.goto('/assets/classes');
    await page.getByLabel('Name', { exact: true }).fill(className);
    await page.getByLabel('Method', { exact: true }).selectOption('straight_line');
    await page.getByLabel('Useful life (months)', { exact: true }).fill('36');
    await page.getByLabel('Residual value (%)', { exact: true }).fill('0');
    await page.getByRole('button', { name: 'Add class', exact: true }).click();
    await expect(page.getByText(className, { exact: true })).toBeVisible();

    await page.goto('/accounting/accounts?view=links');
    const classRow = page.getByRole('row').filter({ hasText: className });
    await expect(classRow).toBeVisible();
    const mappings = [
      ['Cost', '1001 Cash in hand'],
      ['Accumulated_depreciation', '1001 Cash in hand'],
      ['Depreciation_expense', '6020 Depreciation'],
      ['Disposal', '7030 Gain or loss on asset disposal'],
    ] as const;
    for (const [purpose, account] of mappings) {
      await page
        .getByRole('combobox', { name: `${className} ${purpose}`, exact: true })
        .selectOption({ label: account });
    }
    await page.getByRole('button', { name: 'Save links', exact: true }).click();
    const linkStatus = page.getByRole('status');
    await expect(linkStatus).toContainText(/Links saved|Sent for approval/);
    if (await linkStatus.innerText().then((text) => text.includes('Sent for approval'))) {
      const changeLink = page.getByRole('link').filter({ hasText: className }).first();
      await expect(changeLink).toBeVisible();
      await approveConfigChange(page, finance2.page, (await changeLink.getAttribute('href'))!);
    }

    await ensureTrialBooks(page);
    await page.goto('/assets/new');
    await page.getByLabel('Name', { exact: true }).fill(assetName);
    await page.getByLabel('Asset class', { exact: true }).selectOption({ label: className });
    await page.locator('input[name="acquiredOn"]').fill(period.startDate);
    await page.getByLabel('Cost (NPR)', { exact: true }).fill('120000.00');
    await page.getByRole('button', { name: 'Add asset', exact: true }).click();
    await page.waitForURL(/\/assets\/[0-9a-f-]{36}$/i);
    const assetPath = new URL(page.url()).pathname;
    const assetId = assetPath.split('/').pop()!;

    await page.locator('summary').filter({ hasText: 'Put into use' }).click();
    await page.locator('input[name="inServiceOn"]').fill(period.startDate);
    await page.getByRole('button', { name: 'Put into use', exact: true }).click();
    await expect(page.getByText(period.startDate, { exact: true })).toBeVisible();

    await page.goto('/assets/depreciation');
    await page.getByLabel('Period', { exact: true }).selectOption({ label: period.name });
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.waitForURL(/\/assets\/depreciation\/[0-9a-f-]{36}$/i);
    const runPath = new URL(page.url()).pathname;
    const runId = runPath.split('/').pop()!;
    await expect(
      page.getByRole('heading', { name: `Depreciation ${period.name}`, exact: true }),
    ).toBeVisible();
    const lines = page.getByRole('table', { name: 'Depreciation run asset lines' });
    await expect(lines.getByRole('row').filter({ hasText: assetName })).toBeVisible();
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByText('Waiting for approval', { exact: true })).toBeVisible();

    await finance2.page.goto('/inbox');
    const requestRow = finance2.page
      .getByRole('table', { name: 'Waiting approvals' })
      .getByRole('row')
      .filter({ hasText: period.name });
    await expect(requestRow).toBeVisible();
    await requestRow.getByRole('link').click();
    await finance2.page.waitForURL(/\/inbox\/[0-9a-f-]{36}$/i);
    await finance2.page.getByRole('button', { name: 'Approve', exact: true }).click();
    const approval = finance2.page.getByRole('dialog', { name: 'Approve request' });
    await approval
      .getByPlaceholder('Anything the requester should know')
      .fill('F24 depreciation run');
    await approval.getByRole('button', { name: 'Approve', exact: true }).click();
    await finance2.page.waitForURL(/\/inbox\?decided=approve/);

    await page.goto(`/assets/depreciation/${runId}`);
    await expect(page.getByText('Posted', { exact: true })).toBeVisible();
    await page.goto(`/assets/${assetId}`);
    const posted = page.getByRole('table', { name: 'Posted depreciation by period' });
    await expect(posted.getByRole('row').filter({ hasText: period.name })).toBeVisible();
    await page.getByRole('button', { name: 'Dispose', exact: true }).click();
    const disposal = page.getByRole('dialog', { name: 'Dispose of asset' });
    await disposal.getByLabel('Type', { exact: true }).selectOption('scrap');
    await disposal.getByRole('button', { name: 'Send for approval', exact: true }).click();
    await expect(page.getByText('Waiting for approval', { exact: true })).toBeVisible();
  } finally {
    await finance.context.close();
    await finance2.context.close();
  }
});
