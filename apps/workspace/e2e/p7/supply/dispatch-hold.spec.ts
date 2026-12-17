import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { createAndReserveDelivery, dispatchFromDialog, receiveCables } from './delivery-helpers';

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

test('a held delivery stays reserved until its sales order is released, then dispatches', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  const { page } = founder;
  try {
    await receiveCables(page, 1);
    const deliveryOrderId = await createAndReserveDelivery(page, 'SO-QA-S29');
    const holdPanel = page.getByRole('region', { name: 'Delivery hold' });
    await expect(holdPanel.getByText('This order is on hold')).toBeVisible();

    await dispatchFromDialog(page);
    await expect(
      page.getByRole('alert').filter({ hasText: 'Dispatch is blocked: the order is on hold' }),
    ).toBeVisible();
    await expect(page.getByText('Reserved', { exact: true }).first()).toBeVisible();
    await holdPanel.getByRole('link', { name: 'Open the sales order' }).click();
    const release = page.getByRole('button', { name: 'Release delivery', exact: true }).first();
    await expect(release).toBeEnabled();
    await release.click();
    const releaseDialog = page.getByRole('dialog');
    await releaseDialog.getByLabel('Reason').fill(`E2E release ${Date.now()}`);
    await releaseDialog.getByRole('button', { name: 'Release delivery', exact: true }).click();
    await expect(page.getByText('Delivery released', { exact: true })).toBeVisible();

    await page.goto(`/inventory/deliveries/${deliveryOrderId}`);
    await expect(page.getByText(/No hold · Released by/)).toBeVisible();
    await dispatchFromDialog(page);
    await expect(page.getByText('Dispatched', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Delivery note' })).toBeVisible({
      timeout: 60_000,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await captureBoth(page, `s29-dispatch-${shortSha}`);
  } finally {
    await founder.context.close();
  }
});
