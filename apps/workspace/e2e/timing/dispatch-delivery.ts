import { expect } from '@playwright/test';

import { timeAction } from '../helpers/flow-timing';
import { signInAs } from '../helpers/memo-flow';
import { loadPersonas } from '../helpers/personas';
import { TIMING_SAMPLES, type TimingArgs } from '../helpers/timing-samples';
import { createAndReserveDelivery, receiveCables } from '../p7/supply/delivery-helpers';

export async function dispatchDeliveryTiming({ browser, baseURL }: TimingArgs): Promise<void> {
  expect(TIMING_SAMPLES).toBeGreaterThan(0);
  const signed = await signInAs(
    browser,
    baseURL ?? 'https://app.localhost',
    loadPersonas().some((entry) => entry.key === 'warehouse') ? 'warehouse' : 'founder',
  );
  const { page } = signed;
  try {
    await receiveCables(page, TIMING_SAMPLES);
    for (let sample = 0; sample < TIMING_SAMPLES; sample += 1) {
      await createAndReserveDelivery(page, 'SO-QA-S29-T');
      await page.getByRole('button', { name: 'Dispatch', exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      const confirm = dialog.getByRole('button', { name: 'Dispatch', exact: true });
      const dispatched = page.getByText('Dispatched', { exact: true });
      await timeAction('dispatch-delivery', confirm, dispatched, async () => {
        await expect(dispatched).toBeVisible();
      });
    }
  } finally {
    await signed.context.close();
  }
}
