import { expect, test } from '@playwright/test';

import { signInAs } from '../../../../workspace/e2e/helpers/memo-flow';
import { chooseOption, selectByLabel } from '../../../../workspace/e2e/helpers/select';

/**
 * C28: a customer accepts a sent quotation with a purchase order (US-219). Founder sets the evidence policy to
 * `purchase_order` on Settings > Sales, the customer uploads a PO in the accept form, waits for the scan, and accepts.
 * The policy is set back to `signed_quote` afterwards: the portal suite runs one worker, and quotations.spec.ts expects
 * the plain "Accept quotation" form. Every input below is written by .github/qa/export-ids.sh; a missing one fails.
 */
const NEEDS = [
  'PORTAL_E2E_BASE_URL',
  'PORTAL_E2E_STORAGE_STATE',
  'BASE_URL',
  'PORTAL_E2E_PO_SENT_ID',
] as const;

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

test('a customer accepts with a purchase order', async ({ browser }, testInfo) => {
  for (const name of NEEDS) {
    expect(process.env[name], `${name} is written by .github/qa/export-ids.sh`).toBeTruthy();
  }
  const id = process.env.PORTAL_E2E_PO_SENT_ID!.split(',')[testInfo.repeatEachIndex];
  expect(id).toBeTruthy();
  test.setTimeout(240_000);

  const founder = await signInAs(browser, process.env.BASE_URL!, 'founder');
  const policy = () => selectByLabel(founder.page, 'Evidence before an opportunity is won');
  async function setPolicy(key: 'purchase_order' | 'signed_quote', label: string) {
    await founder.page.goto('/settings/sales');
    await chooseOption(policy(), key);
    await founder.page.getByRole('button', { name: 'Save' }).click();
    await founder.page.reload();
    await expect(policy()).toContainText(label);
  }

  await setPolicy('purchase_order', 'Purchase order');
  const customer = await browser.newContext({
    storageState: process.env.PORTAL_E2E_STORAGE_STATE!,
    baseURL: process.env.PORTAL_E2E_BASE_URL!,
  });
  try {
    const page = await customer.newPage();
    await page.goto(`/quotations/${id}`);
    const documents = page.getByRole('group', { name: 'Documents we need' });
    await expect(documents.getByRole('heading', { name: 'Purchase order' })).toBeVisible();
    await documents
      .getByLabel('File')
      .first()
      .setInputFiles({ name: 'po.pdf', mimeType: 'application/pdf', buffer: PDF });
    await documents.getByLabel('Number').first().fill('PO-E2E-1');
    await expect(documents.getByText('Ready')).toBeVisible({ timeout: 120_000 });
    const accept = page.getByRole('button', { name: 'Accept and send' });
    await expect(accept).toBeEnabled();
    await page.getByLabel('Your full name').fill('Ram Thapa');
    await page.getByRole('checkbox').first().check();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.screenshot({
        path: testInfo.outputPath(`c28-accept-with-po-${width}.png`),
        fullPage: true,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    await accept.click();
    await expect(page.getByText('What happens next')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Documents we need' })).toHaveCount(0);
  } finally {
    await setPolicy('signed_quote', 'Signed quotation');
    await customer.close();
    await founder.context.close();
  }
});
