import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { approveInboxRequest } from '../../helpers/fixture-flow';
import { signInAs } from '../../helpers/memo-flow';
import { chooseOption, selectByLabel } from '../../helpers/select';
import { captureBoth, fits } from '../../helpers/p5-project';

function futureUniqueDate(): string {
  const day = Math.floor(Date.now() / 1_000) % 365;
  const date = new Date(Date.UTC(2099, 0, 1 + day));
  return date.toISOString().slice(0, 10);
}

test('finance corrects a rate and runs a revaluation', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const rateDate = futureUniqueDate();
  const finance = await signInAs(browser, app, 'finance');
  try {
    const { page } = finance;
    await page.goto('/settings/currencies');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Currencies and exchange rates' }),
    ).toBeVisible();
    await chooseOption(selectByLabel(page, 'Currency'), 'USD');
    await page.getByLabel('Rate (NPR for 1 unit)', { exact: true }).fill('133');
    await fillDateField(page, 'Applies from', rateDate);
    await page.getByLabel('Source', { exact: true }).fill('e2e');
    await page.getByRole('button', { name: 'Add rate', exact: true }).click();
    await expect(page.getByText(`Added USD rate 133 for ${rateDate}.`)).toBeVisible();

    const row = page
      .getByRole('table', { name: 'Exchange rates, newest first' })
      .getByRole('row')
      .filter({ hasText: rateDate });
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: 'Correct this rate' }).click();
    const dialog = page.getByRole('dialog', { name: `Correct the USD rate of ${rateDate}` });
    await dialog.getByLabel('Correct rate (NPR)', { exact: true }).fill('135.5');
    await dialog.getByLabel('Reason', { exact: true }).fill('Typed the wrong rate');
    await dialog.getByRole('button', { name: 'Send for approval', exact: true }).click();
    // CorrectRateDialog unmounts on revalidatePath when the row switches to pending approval.
    await expect(dialog).toBeHidden();
    await expect(row.getByText('Correction waiting for approval')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await captureBoth(page, 'f22-rate-correction-dialog');
  } finally {
    await finance.context.close();
  }

  const finance2 = await signInAs(browser, app, 'finance2');
  try {
    await approveInboxRequest(
      finance2.page,
      `USD ${rateDate}`,
      'Corrected the saved exchange rate.',
    );
  } finally {
    await finance2.context.close();
  }

  const reviewer = await signInAs(browser, app, 'finance');
  try {
    const { page } = reviewer;
    await page.goto('/settings/currencies');
    const row = page
      .getByRole('table', { name: 'Exchange rates, newest first' })
      .getByRole('row')
      .filter({ hasText: rateDate });
    await expect(row.getByText('135.50', { exact: true })).toBeVisible();

    await page.goto('/accounting/revaluation');
    await expect(page.getByRole('heading', { level: 1, name: 'Revaluation' })).toBeVisible();
    const period = selectByLabel(page, 'Period');
    if ((await period.count()) === 0) {
      await expect(page.getByText('No month has ended yet.')).toBeVisible();
      return;
    }
    await chooseOption(period, { index: 0 });
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: /^Revaluation / })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Revaluation lines', exact: true }),
    ).toBeVisible();
    await captureBoth(page, 'f22-revaluation-detail');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await reviewer.context.close();
  }
});
