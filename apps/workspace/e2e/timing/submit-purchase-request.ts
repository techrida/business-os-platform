import { expect, test } from '@playwright/test';

import { fillDateField } from '../helpers/date-fields';
import { timeAction } from '../helpers/flow-timing';
import { signInAs } from '../helpers/memo-flow';
import { chooseOption, selectByName } from '../helpers/select';
import { TIMING_SAMPLES, type TimingArgs } from '../helpers/timing-samples';

/**
 * Timing samples for the release speed gate, run by each `submit-purchase-request-<part>.spec.ts`: Procurement saves
 * and submits TIMING_SAMPLES fresh purchase requests (submit-purchase-request). Filling the form and saving the draft
 * are not timed.
 */
export async function submitPurchaseRequestTiming({ browser, baseURL }: TimingArgs): Promise<void> {
  test.setTimeout(900_000);
  const { context, page } = await signInAs(
    browser,
    baseURL ?? 'https://app.localhost',
    'procurement',
  );
  try {
    for (let i = 0; i < TIMING_SAMPLES; i++) {
      await page.goto('/procurement/requests/new');
      await page.waitForLoadState('networkidle');
      await fillDateField(page, 'Needed by', '2030-12-31');
      await chooseOption(selectByName(page, 'departmentId'), { label: /operations/i });
      await chooseOption(selectByName(page, 'costCenterId'), { label: /operations/i });
      await page.getByLabel('Budget code').fill('QA-TIMING');
      await page.getByLabel('Why is this needed?').fill(`Timing sample ${i + 1}`);
      await page.getByLabel('Description', { exact: true }).fill('Office chairs');
      await page.getByLabel('Unit', { exact: true }).fill('pcs');
      await page.getByLabel('Quantity', { exact: true }).fill('2');
      await page.getByLabel(/Estimated unit price/).fill('6000.00');
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await expect(page).toHaveURL(/\/procurement\/requests\/[0-9a-f-]{36}\?created=1$/);
      await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      const confirm = page
        .getByRole('dialog', { name: 'Submit for approval?' })
        .getByRole('button', { name: 'Submit for approval', exact: true });
      const awaiting = page.getByText('Awaiting approval', { exact: true });
      await timeAction('submit-purchase-request', confirm, awaiting, async () => {
        await expect(awaiting).toBeVisible();
      });
    }
  } finally {
    await context.close();
  }
}
