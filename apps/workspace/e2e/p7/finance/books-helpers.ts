import { expect, type Page } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';

const NO_ACCOUNTS = 'No accounts yet. Load the default chart or add the first account.';
const NO_FISCAL_YEAR = 'No fiscal year yet. Create the first one to date documents into periods.';

export function kathmanduToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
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

/** Loads the default chart of accounts when the entity's chart is still empty. */
export async function ensureDefaultChart(page: Page): Promise<void> {
  await page.goto('/accounting/accounts');
  const emptyChart = page.getByRole('heading', { name: NO_ACCOUNTS });
  const chart = page.getByRole('table', { name: 'Chart of accounts' });
  await expect(emptyChart.or(chart)).toBeVisible();
  if (await emptyChart.isVisible()) {
    await page.getByRole('button', { name: 'Load default chart', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Load the default chart' })
      .getByRole('button', { name: 'Load default chart', exact: true })
      .click();
    await expect(chart).toBeVisible();
  }
}

/** Ensures a fiscal year with periods covering today exists in the entity. */
export async function ensureFiscalYearCoveringToday(page: Page): Promise<void> {
  const today = kathmanduToday();
  await page.goto('/accounting/periods');
  const noYear = page.getByRole('heading', { name: NO_FISCAL_YEAR });
  const periods = page.getByRole('table').first();
  await expect(noYear.or(periods)).toBeVisible();
  if ((await noYear.isVisible()) || !(await hasPeriodForDate(page, today))) {
    await page.getByRole('button', { name: 'Create next fiscal year', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /^Create fiscal year/ });
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect.poll(() => hasPeriodForDate(page, today), { timeout: 60_000 }).toBe(true);
  }
}

/** Ensures an active posting rule set exists (effective from 2000-01-01 so all QA documents post). */
export async function ensureActivePostingRules(page: Page): Promise<void> {
  await page.goto('/settings/posting-rules');
  const empty = page.getByRole('heading', { name: 'No posting rules yet' });
  const table = page.getByRole('table', { name: 'Rule sets' });
  await expect(empty.or(table)).toBeVisible();

  const activeRow = table.getByRole('row').filter({ hasText: 'Active' }).first();
  if ((await table.isVisible()) && (await activeRow.count()) > 0) return;

  const fromTemplate = page.getByRole('button', {
    name: 'Create from default rules',
    exact: true,
  });
  const submitButton = page.getByRole('button', { name: 'Submit for approval', exact: true });
  if (await fromTemplate.isVisible()) {
    await fromTemplate.click();
    await expect(submitButton).toBeVisible();
  } else if (!(await submitButton.isVisible())) {
    const editLink = page.getByRole('link', { name: 'Edit draft', exact: true });
    if (await editLink.isVisible()) {
      await editLink.click();
      await expect(submitButton).toBeVisible();
    }
  }

  await submitButton.click();
  const dialog = page.getByRole('dialog', { name: /^Submit set / });
  await fillDateField(page, 'Starts on', '2000-01-01');
  await dialog.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(activeRow).toBeVisible({ timeout: 30_000 });
}

/**
 * Ensures the entity has its default chart, a fiscal year covering today, an active posting rule
 * set, books in Trial state, and a finished initial posting rebuild.
 */
export async function ensureTrialBooks(page: Page): Promise<void> {
  const setupBadge = page.getByText('Setup', { exact: true });
  const trialBadge = page.getByText('Trial', { exact: true });
  const liveBadge = page.getByText('Live', { exact: true });

  await page.goto('/accounting/books');
  // Wait for real page state rather than <h1>Books</h1>, which loading.tsx also renders.
  await expect(setupBadge.or(trialBadge).or(liveBadge)).toBeVisible();

  if (await setupBadge.isVisible()) {
    await ensureDefaultChart(page);
    await ensureFiscalYearCoveringToday(page);
    await ensureActivePostingRules(page);

    await page.goto('/accounting/books');
    await expect(setupBadge.or(trialBadge)).toBeVisible();
    if (await setupBadge.isVisible()) {
      await page.getByRole('button', { name: 'Start trial', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Start the trial' });
      await dialog.getByRole('button', { name: 'Start trial', exact: true }).click();
      // StartTrialButton unmounts as soon as revalidatePath returns books.state === 'trial'.
      await expect(trialBadge).toBeVisible({ timeout: 120_000 });
    }
  }

  await expect(trialBadge).toBeVisible({ timeout: 120_000 });

  // Wait for the trial rebuild worker run to finish so downstream reports and tie-outs are ready.
  await expect(async () => {
    await page.goto('/accounting/books');
    await expect(trialBadge).toBeVisible();
    await expect(
      page.getByText('A rebuild is running. This page shows the last finished run.'),
    ).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Last run: generation/ })).toBeVisible();
  }).toPass({ timeout: 120_000 });
}
