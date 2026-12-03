import { expect, test } from '@playwright/test';

import { timeAction } from '../helpers/flow-timing';
import { signInAs } from '../helpers/memo-flow';
import { chooseOption, selectByLabel } from '../helpers/select';
import { required, TIMING_SAMPLES, type TimingArgs } from '../helpers/timing-samples';

/**
 * Timing samples for the release speed gate, run by each `save-quotation-<part>.spec.ts`: Sales saves TIMING_SAMPLES
 * new one-line quotation drafts on the fixture opportunity (save-quotation). Filling the line is not timed.
 */
export async function saveQuotationTiming({ browser, baseURL }: TimingArgs): Promise<void> {
  test.setTimeout(900_000);
  const opportunityId = required('E2E_OPPORTUNITY_ID');
  const { context, page } = await signInAs(browser, baseURL ?? 'https://app.localhost', 'sales');
  try {
    for (let i = 0; i < TIMING_SAMPLES; i++) {
      await page.goto(`/quotations/new?opportunityId=${opportunityId}&another=1`);
      await expect(page.getByRole('heading', { name: 'New quotation', level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await page.getByRole('button', { name: 'Add line', exact: true }).click();
      const add = page.getByRole('dialog', { name: 'Add line' });
      await add.getByRole('combobox', { name: 'Title', exact: true }).fill(`Timing line ${i + 1}`);
      await chooseOption(selectByLabel(add, 'Type'), 'service');
      await add.getByLabel('Unit', { exact: true }).fill('lot');
      await add.getByRole('spinbutton', { name: 'Quantity' }).fill('1');
      await add.getByRole('textbox', { name: /^Rate \(/ }).fill('50000');
      await chooseOption(selectByLabel(add, 'Tax code'), { index: 0 });
      await add.getByRole('button', { name: 'Add line', exact: true }).click();
      await expect(page.getByRole('table', { name: 'Quotation lines' })).toContainText(
        `Timing line ${i + 1}`,
      );
      const heading = page.getByRole('heading', { level: 1, name: /^QT-/ });
      await timeAction(
        'save-quotation',
        page.getByRole('button', { name: 'Save draft', exact: true }),
        heading,
        async () => {
          await expect(page).toHaveURL(/\/quotations\/[^/]+\/edit\?saved=1/);
          await expect(heading).toBeVisible();
        },
      );
    }
  } finally {
    await context.close();
  }
}
