// C21: a recurring quotation. The Founder opens a new quotation, picks Recurring billing and sees the recurrence
// box; the total before VAT follows the amount and the number of periods. Screens at 1280 and 390 go to
// BOS_E2E_P5_EVIDENCE_DIR.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

test('E1 the founder picks recurring billing and sees the total before VAT', async ({
  browser,
  baseURL,
}) => {
  test.skip(!process.env.BASE_URL || !process.env.BOS_DEV_PERSONAS_FILE, 'Requires the QA stack');
  test.setTimeout(120_000);
  const opportunityId = process.env.E2E_OPPORTUNITY_ID;
  expect(opportunityId, 'E2E_OPPORTUNITY_ID is set by .github/qa/export-ids.sh').toBeTruthy();
  const { page, context } = await signInAs(browser, baseURL!, 'founder');
  try {
    // Quotations start from an opportunity; another=1 opens a new draft form.
    await page.goto(`/quotations/new?opportunityId=${opportunityId}&another=1`);
    await chooseOption(selectByLabel(page, 'Billing'), { label: 'Recurring' });

    for (const label of [
      'Every',
      'Calendar',
      'Bill',
      'Amount per period',
      'Number of periods',
      'First period starts',
      'At the end',
    ]) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    }

    await page.getByLabel('Amount per period', { exact: true }).fill('50000');
    await page.getByLabel('Number of periods', { exact: true }).fill('12');
    await expect(page.getByText('Total before VAT:')).toContainText('6,00,000');

    const sha = (process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);
    await captureBoth(page, `c21-recurring-${sha}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await context.close();
  }
});
