import { expect, test } from '@playwright/test';

import { timeAction } from '../helpers/flow-timing';
import { pickFromCombobox } from '../helpers/fixture-flow';
import { signInAs } from '../helpers/memo-flow';
import { minimalPdf } from '../helpers/pdf-fixture';
import { required, TIMING_SAMPLES, type TimingArgs } from '../helpers/timing-samples';

/**
 * Timing samples for the release speed gate, run by each `record-payment-<part>.spec.ts`: the Accountant records
 * TIMING_SAMPLES payments, each with its own PDF proof (record-payment). Choosing the file and the upload are not
 * timed. A press while the proof's virus scan is still running is a failed sample (kept in the data, not in the
 * percentiles) and is pressed again.
 */
export async function recordPaymentTiming({ browser, baseURL }: TimingArgs): Promise<void> {
  test.setTimeout(900_000);
  const customer = required('BOS_E2E_PAYMENT_CUSTOMER');
  const { context, page } = await signInAs(
    browser,
    baseURL ?? 'https://app.localhost',
    'accountant',
  );
  try {
    for (let i = 0; i < TIMING_SAMPLES; i++) {
      await page.goto('/payments/new');
      await pickFromCombobox(page, 'Customer', customer.split(' ')[0] ?? customer, customer);
      await page.getByLabel('Amount received').fill('100.00');
      await page.getByLabel('Bank reference').fill(`QA-TIMING-${i + 1}-${Date.now()}`);
      await page.getByLabel('Add proof files').setInputFiles({
        name: 'timing-slip.pdf',
        mimeType: 'application/pdf',
        buffer: minimalPdf(`Timing slip ${i + 1}`),
      });
      await expect(
        page.getByRole('list', { name: 'Uploaded proof' }).getByText('timing-slip.pdf'),
      ).toBeVisible({ timeout: 60_000 });
      let opened = false;
      for (let attempt = 0; attempt < 30 && !opened; attempt += 1) {
        if (attempt > 0) {
          await expect(page.getByText(/A proof file is not ready yet/)).toBeVisible();
          await page.waitForTimeout(1_000);
        }
        await page.getByRole('button', { name: 'Record payment', exact: true }).click();
        const confirm = page
          .getByRole('dialog')
          .getByRole('button', { name: 'Confirm', exact: true });
        const awaiting = page.getByText('Awaiting verification', { exact: true });
        opened = await timeAction('record-payment', confirm, awaiting, async () => {
          const success = await page
            .waitForURL(/\/payments\/[0-9a-f-]{36}$/, { timeout: 10_000 })
            .then(() => true)
            .catch(() => false);
          if (!success) return false;
          await expect(awaiting).toBeVisible();
          return true;
        });
      }
      expect(opened, `payment ${i + 1} was never recorded`).toBe(true);
    }
  } finally {
    await context.close();
  }
}
