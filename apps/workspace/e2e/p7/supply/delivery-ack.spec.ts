import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth } from '../../helpers/p5-project';
import { createAndReserveDelivery, dispatchFromDialog, receiveCables } from './delivery-helpers';

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);
const SIGNED_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

test('records a dispatched delivery with the customer’s signed note', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  const { page } = founder;
  try {
    await receiveCables(page, 1);
    const deliveryOrderId = await createAndReserveDelivery(page, 'SO-QA-S29-T');
    await dispatchFromDialog(page);
    await expect(page.getByText('Dispatched', { exact: true }).first()).toBeVisible();

    const noteLink = page.getByRole('link', { name: 'Download delivery note', exact: true });
    for (
      let attempt = 0;
      attempt < 12 && !(await noteLink.isVisible().catch(() => false));
      attempt += 1
    ) {
      await page.waitForTimeout(5_000);
      await page.reload();
    }
    await expect(noteLink).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Record delivery', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Received by').fill('QA Receiver');
    await dialog.getByLabel('Signed delivery note').setInputFiles({
      name: 'signed.pdf',
      mimeType: 'application/pdf',
      buffer: SIGNED_PDF,
    });
    await expect(dialog.getByText('Checks passed', { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await dialog.getByRole('button', { name: 'Record delivery', exact: true }).click();

    await expect(page.getByText('Delivered', { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('QA Receiver', { exact: true })).toBeVisible();
    await captureBoth(page, `s29-delivered-${shortSha}`);
    expect(deliveryOrderId).toMatch(/^[0-9a-f-]{36}$/i);
  } finally {
    await founder.context.close();
  }
});
