import { expect, test } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';

/**
 * A vendor answers the current version of a QA purchase order (unit S07). A version answered by an earlier run shows
 * the answer instead of the form, so a repeat run checks the answered line only. The QA job writes all three
 * variables; a missing one fails the test instead of skipping it.
 */
const base = process.env.PORTAL_E2E_BASE_URL;
const storageState = process.env.PORTAL_E2E_VENDOR_STATE;
const poId = process.env.PORTAL_E2E_VENDOR_PO_ID;
if (storageState) test.use({ storageState, baseURL: base });

test('a vendor acknowledges a purchase order version', async ({ page }) => {
  expect(base, 'PORTAL_E2E_BASE_URL is set by QA').toBeTruthy();
  expect(storageState, 'PORTAL_E2E_VENDOR_STATE is set by QA').toBeTruthy();
  expect(poId, 'PORTAL_E2E_VENDOR_PO_ID is set by QA').toBeTruthy();

  await page.goto(`/vendor/purchase-orders/${poId}`);
  await expect(page.getByRole('heading', { name: 'Your answer' })).toBeVisible();

  const acknowledge = page.getByRole('button', { name: 'Acknowledge', exact: true });
  if (await acknowledge.isVisible()) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(
      new Date(),
    );
    await fillDateField(page, 'Promised delivery date', today);
    await acknowledge.click();
    await expect(page.getByText('Thank you. Your answer was sent.')).toBeVisible();
  }
  const answered = page.getByText(/You acknowledged version/);
  await expect(answered).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(answered).toBeVisible();
});
