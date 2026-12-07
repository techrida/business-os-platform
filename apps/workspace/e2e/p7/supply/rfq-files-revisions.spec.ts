// S03 against the real stack with the virus scanner (`pnpm stack:up:files`): an RFQ shares a PDF with its vendors,
// takes a quotation, then a revised quotation from the same vendor, and the old one stays listed read-only.
// BOS_E2E_S03_RFQ_PR_ID is this spec's own department-approved request PR-QA-S03 (.github/qa/demo-data-p7.sql;
// opening an RFQ uses a request up, so it shares none with the p4 or S02 specs), set by .github/qa/export-ids.sh.
import { expect, test, type Page } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../helpers/select';

const PR_ID = process.env.BOS_E2E_S03_RFQ_PR_ID ?? '';
const VENDOR = 'Dev Vendor Co';

/** Fills the quotation form for the one request line and saves it; the scanner must pass the file first. */
async function recordQuotation(page: Page, unitPrice: string, filename: string) {
  // The vendor picker starts empty, including when recording a revision.
  const vendor = page.getByRole('combobox', { name: 'Vendor', exact: true });
  await vendor.click();
  await page.getByRole('option', { name: VENDOR, exact: true }).click();
  await expect(vendor).toHaveValue(VENDOR);
  const document = page.getByRole('group', { name: 'Quotation document' });
  await document.locator('input[type="file"]').setInputFiles({
    name: filename,
    mimeType: 'application/pdf',
    buffer: minimalPdf(`S03 ${filename}`),
  });
  // The progress message and its live announcement both contain the filename.
  // Wait for the completed upload's file chip, not either progress message.
  await expect(document.getByText(filename, { exact: true })).toBeVisible({ timeout: 90_000 });
  await page
    .getByLabel(/Unit price/)
    .first()
    .fill(unitPrice);
  // The required select omits its empty placeholder from the visible options.
  await chooseOption(selectByLabel(page, /Tax code/).first(), { index: 0 });
  const save = page.getByRole('button', { name: 'Record quotation' });
  await expect(save).toBeEnabled({ timeout: 90_000 });
  await save.click();
}

test('shares a file and records a revision on an RFQ', async ({ browser, baseURL }) => {
  expect(PR_ID, 'BOS_E2E_S03_RFQ_PR_ID is set by .github/qa/export-ids.sh').not.toBe('');
  test.setTimeout(300_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const shared = `drawing-${Date.now()}.pdf`;
  const opened: Signed[] = [];
  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const { page } = founder;

    await test.step('open an RFQ inviting Dev Vendor Co', async () => {
      await page.goto(`/procurement/rfqs/new?pr=${PR_ID}`);
      await expect(page.locator('input[type="hidden"][name="purchaseRequestId"]')).toHaveValue(
        PR_ID,
      );
      await fillDateField(page, 'Quotation deadline', '2030-01-15', '17:00');
      await page
        .getByRole('group', { name: /Invited vendors/ })
        .getByRole('checkbox', { name: VENDOR, exact: true })
        .check();
      await page.getByRole('button', { name: 'Open RFQ' }).click();
      await expect(page).toHaveURL(/\/procurement\/rfqs\/[0-9a-f-]{36}\?created=1/);
      // The success toast sits over the page's top-right actions and holds while the pointer is on it, so a click
      // aimed at 'Enter a quotation' would keep it open. Read it and dismiss it, as a user would.
      const toast = page
        .getByRole('listitem')
        .filter({ hasText: 'The RFQ was opened and the purchase request moved to sourcing.' });
      await toast.getByRole('button', { name: 'Dismiss' }).click();
      await expect(toast).toBeHidden();
    });
    const rfqPath = new URL(page.url()).pathname;

    await test.step('share a PDF with the vendors', async () => {
      await expect(page.getByText('No files shared yet')).toBeVisible();
      await page.getByLabel('File to share').setInputFiles({
        name: shared,
        mimeType: 'application/pdf',
        buffer: minimalPdf('S03 shared drawing'),
      });
      await expect(
        page.getByRole('list', { name: 'Files for vendors' }).getByText(shared),
      ).toBeVisible({ timeout: 30_000 });
    });

    await test.step('enter a quotation for the vendor', async () => {
      await page.getByRole('link', { name: 'Enter a quotation', exact: true }).click();
      await recordQuotation(page, '12000.00', `quote-${Date.now()}.pdf`);
      await expect(page).toHaveURL(new RegExp(`${rfqPath}(\\?|$)`));
    });

    await test.step('record a lower revision; the old quotation stays read-only', async () => {
      await page.getByRole('link', { name: `Record a revised quotation from ${VENDOR}` }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Record a revised quotation' }),
      ).toBeVisible();
      await recordQuotation(page, '11000.00', `revised-${Date.now()}.pdf`);
      await expect(page).toHaveURL(/\?revised=1/);
      await expect(page.getByText('Revision 2', { exact: true })).toBeVisible();
      await expect(page.getByText(`Earlier revisions from ${VENDOR} (1)`)).toBeVisible();
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
