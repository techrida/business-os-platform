import { expect, test } from '@playwright/test';

import { minimalPdf } from '../../../../workspace/e2e/helpers/pdf-fixture';
import { fillDateField } from '../../helpers/date-fields';

/**
 * A vendor tells us about a delivery against the issued QA order PO-QA-1, with a challan, then withdraws the notice
 * (unit S08). Withdrawing leaves the order open, so a repeat run passes too. The QA job writes both variables; a
 * missing one fails the test instead of skipping it.
 */
const base = process.env.PORTAL_E2E_BASE_URL;
const storageState = process.env.PORTAL_E2E_VENDOR_STATE;
if (storageState) test.use({ storageState, baseURL: base });

test('a vendor sends a delivery notice with a challan and withdraws it', async ({ page }) => {
  expect(base, 'PORTAL_E2E_BASE_URL is set by .github/workflows/qa.yml').toBeTruthy();
  expect(
    storageState,
    'PORTAL_E2E_VENDOR_STATE is written by .github/qa/export-ids.sh',
  ).toBeTruthy();

  const reference = `CH-${Date.now().toString(36).toUpperCase()}`;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());

  await page.goto('/vendor/deliveries');
  await page.getByRole('link', { name: 'Tell us about a delivery' }).click();
  await page.waitForLoadState('networkidle');

  // Typed before the order is chosen: choosing it must keep the value.
  await page.getByLabel('Challan number').fill(reference);
  // The shared Select: open its trigger (the button beside the hidden field), pick by label.
  await page.locator('input[name="purchaseOrderId"]').locator('..').getByRole('button').click();
  await page.getByRole('option', { name: /PO-QA-1/ }).click();
  await expect(page.getByRole('table', { name: 'What is on the way' })).toBeVisible();
  await expect(page.getByLabel('Challan number')).toHaveValue(reference);

  await fillDateField(page, 'Dispatch date', today);
  await page.getByLabel('Challan', { exact: true }).setInputFiles({
    name: 'challan.pdf',
    mimeType: 'application/pdf',
    buffer: minimalPdf('P7 challan'),
  });
  await expect(page.getByRole('list', { name: 'Uploaded file' }).first()).toContainText(
    'challan.pdf',
  );
  await page.getByRole('button', { name: 'Send delivery notice' }).click();

  await expect(page.getByText('Delivery notice sent.')).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: reference });
  await expect(row).toContainText('Sent');

  await row.locator('summary').click();
  await row.locator('form').getByRole('button', { name: 'Withdraw', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: reference })).toContainText('Withdrawn');
});
