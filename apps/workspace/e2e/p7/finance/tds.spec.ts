// Settings > Tax and Tax > TDS against the real stack (F20): the Founder adds a 0% withholding code, sees it marked
// Example, opens both TDS registers for this month and downloads the withheld one as CSV.
import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

/** Today in Kathmandu as YYYY-MM-DD: the app's day, whatever the runner's time zone. */
function kathmanduToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
}

test('Finance adds a withholding code and opens both TDS registers', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  // QA repeats specs and nothing is ever deleted, so each run adds its own code.
  const code = `E2E-${String(Date.now()).slice(-6)}`;
  const today = kathmanduToday();
  const firstOfMonth = `${today.slice(0, 8)}01`;
  const founder = await signInAs(browser, app, 'founder');
  const { page } = founder;

  try {
    await test.step('add a 0% withholding code, marked Example', async () => {
      await page.goto('/settings/tax');
      await expect(page.getByRole('heading', { level: 1, name: 'Tax' })).toBeVisible();
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('heading', { name: 'Add withholding code' })).toBeVisible();
      await dialog.getByLabel('Name', { exact: true }).fill('E2E placeholder');
      await dialog.getByLabel('Code', { exact: true }).fill(code);
      await dialog.getByLabel('Rate', { exact: true }).fill('0');
      // "In use from" opens on today.
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByText(`Withholding code ${code} added.`)).toBeVisible();
      const row = page
        .getByRole('table', { name: /Withholding codes/ })
        .getByRole('row')
        .filter({ hasText: code });
      await expect(row).toHaveCount(1);
      await expect(row.getByText('Example', { exact: true })).toBeVisible();
    });

    await test.step('open the TDS registers for this month', async () => {
      await page.goto('/tax/tds');
      await expect(page.getByRole('heading', { level: 1, name: 'TDS registers' })).toBeVisible();
      await fillDateField(page, 'From (AD)', firstOfMonth);
      await fillDateField(page, 'To (AD)', today);
      await page.getByRole('button', { name: 'Show register' }).click();
      await expect(page).toHaveURL(new RegExp(`from=${firstOfMonth}&to=${today}`));
      await expect(
        page.getByRole('heading', { name: 'Deducted from vendors', exact: true }),
      ).toBeVisible();
      await page.getByRole('link', { name: 'Withheld by customers', exact: true }).click();
      await expect(page).toHaveURL(/register=withheld/);
      await expect(
        page.getByRole('heading', { name: 'Withheld by customers', exact: true }),
      ).toBeVisible();
    });

    await test.step('download the withheld register as CSV', async () => {
      const exportLink = page.getByRole('link', { name: 'Export CSV' });
      await expect(exportLink).toHaveAttribute(
        'href',
        `/tax/tds/export?register=withheld&from=${firstOfMonth}&to=${today}`,
      );
      const pendingDownload = page.waitForEvent('download');
      await exportLink.click();
      const download = await pendingDownload;
      expect(await download.failure()).toBeNull();
      expect(download.suggestedFilename()).toMatch(/^tds-withheld-/);
    });

    await test.step('fits a phone screen', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole('heading', { level: 1, name: 'TDS registers' })).toBeVisible();
      await fits(page);
    });
  } finally {
    await founder.context.close();
  }
});
