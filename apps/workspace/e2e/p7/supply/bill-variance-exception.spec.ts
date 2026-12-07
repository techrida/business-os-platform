// A bill outside the tolerance goes to Finance as a match exception (US-413, unit S06) against the real stack, on the
// fixture draft PO-QA-P7-S06 (.github/qa/demo-data-p7.sql, supply section). The spec issues it once. No receipt exists,
// so any billed quantity is more than arrived and the bill is held with a quantity variance. It runs again on the same
// stack: each run adds one bill with a new invoice number.
import { expect, test } from '@playwright/test';

import { inboxRow, signInAs, type Signed } from '../../helpers/memo-flow';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../helpers/select';

const NUMBER = 'PO-QA-P7-S06';

test('a bill outside the tolerance goes to Finance as a match exception', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const { page } = founder;
    await page.goto(`/procurement/orders?q=${encodeURIComponent(NUMBER)}`);
    await page.getByRole('link', { name: NUMBER }).first().click();
    await expect(page.getByRole('heading', { name: 'Lines' })).toBeVisible();
    const orderId = new URL(page.url()).pathname.split('/').filter(Boolean).pop() ?? '';
    expect(orderId).not.toBe('');

    const issue = page.getByRole('button', { name: 'Issue purchase order' });
    if (await issue.isVisible()) {
      await issue.click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Issue purchase order' }).click();
      // Issuing re-renders the detail page, removing the trigger and its dialog.
      await expect(issue).toHaveCount(0, { timeout: 30_000 });
      await expect(dialog).toBeHidden();
    }

    await expect(
      page
        .getByRole('heading', { level: 1 })
        .locator('xpath=..')
        .getByText('Issued', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'First issue' })).toBeVisible();

    await page.goto(`/payables/bills/new?po=${orderId}`);
    await page.waitForLoadState('networkidle');
    const invoiceNumber = `S06-INV-${Date.now()}`;
    await page.locator('input[name="vendorInvoiceNo"]').fill(invoiceNumber);
    await page.locator('input[type="file"]').setInputFiles({
      name: 'invoice.pdf',
      mimeType: 'application/pdf',
      buffer: minimalPdf('S06 vendor invoice'),
    });
    await page.getByRole('button', { name: 'Upload invoice', exact: true }).click();
    await expect(page.getByText('Invoice uploaded').first()).toBeVisible({ timeout: 60_000 });
    await page.getByLabel('Quantity', { exact: true }).first().fill('1');
    await page.getByLabel('Unit price', { exact: true }).first().fill('79646.02');
    await chooseOption(selectByLabel(page, 'VAT'), { label: /13/ });
    await page.getByRole('combobox', { name: 'Expense account', exact: true }).click();
    await page.getByRole('option').first().click();
    await page.getByRole('button', { name: 'Create bill', exact: true }).click();

    await expect(page).toHaveURL(/\/payables\/bills\/[0-9a-f-]{36}(\?created=1)?$/);
    await expect(page.getByText('This bill is outside the tolerance').first()).toBeVisible();
    await page.getByRole('button', { name: 'Request match exception' }).click();
    const exception = page.getByRole('dialog');
    await exception
      .getByLabel('Reason for the exception')
      .fill('Billed before the goods arrived (P7 S06 check)');
    await exception.getByRole('button', { name: 'Send to Finance' }).click();
    // The action refreshes the page and unmounts its dialog. Assert the saved
    // status instead of a transient success notice owned by that dialog.
    await expect(page.getByText('Exception pending', { exact: true })).toBeVisible();
    await expect(exception).toBeHidden();
    await expect(page.getByRole('button', { name: 'Request match exception' })).toHaveCount(0);

    // Prove the actual routing, not just the requester's success notice.
    const finance = await signInAs(browser, appBase, 'finance');
    opened.push(finance);
    const title = `Match exception for invoice ${invoiceNumber}`;
    await finance.page.goto(`/inbox?q=${encodeURIComponent(title)}`);
    await expect(inboxRow(finance.page, title)).toBeVisible({ timeout: 30_000 });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
