import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

import { approveInboxRequest, idFromUrl, pickFromCombobox } from '../../helpers/fixture-flow';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../helpers/select';

const VENDOR = 'Dev Vendor Co';
const run = randomUUID().slice(0, 8);
async function until(page: Page, path: string, text: string) {
  await expect(async () => {
    await page.goto(path);
    await expect(page.getByText(text, { exact: true }).first()).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 60_000 });
}

// A fresh bill is approved through the existing producer screens. The standard isolated QA seed supplies the
// approved vendor and verified bank account, as in the existing F11 journey; no record ids or optional skip gates.
test('E1 finance sees the aging, builds a request from the due list and opens the statement', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(900_000);
  const opened: Signed[] = [];
  const as = async (key: string) => {
    const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', key);
    opened.push(signed);
    return signed.page;
  };
  try {
    let billId = '',
      billNumber = '';
    await test.step('a bill of 1,000.00 is entered, submitted and approved', async () => {
      const enterer = await as('founder');
      await enterer.goto('/payables/bills/new');
      await enterer.waitForLoadState('networkidle');
      await pickFromCombobox(enterer, 'Vendor', 'Dev Vendor', VENDOR);
      await enterer.locator('input[name="vendorInvoiceNo"]').fill(`F12-${run}`);
      await enterer.locator('input[type="file"]').setInputFiles({
        name: 'invoice.pdf',
        mimeType: 'application/pdf',
        buffer: minimalPdf('F12 vendor invoice'),
      });
      await enterer.getByRole('button', { name: 'Upload invoice', exact: true }).click();
      await expect(enterer.getByText('Invoice uploaded').first()).toBeVisible({ timeout: 60_000 });
      await enterer.getByLabel('Quantity', { exact: true }).first().fill('1');
      await enterer.getByLabel('Unit price', { exact: true }).first().fill('1000.00');
      // No VAT, so the bill's payable total is the 1,000.00 the request pays in full.
      await chooseOption(selectByLabel(enterer, 'VAT'), { label: /exempt|zero|no vat/i });
      const account = enterer.getByRole('combobox', { name: 'Expense account', exact: true });
      await account.click();
      await enterer.getByRole('option').first().click();
      await enterer.getByRole('button', { name: 'Create bill', exact: true }).click();
      await expect(enterer).toHaveURL(/\/payables\/bills\/[0-9a-f-]{36}(\?created=1)?$/);
      billId = idFromUrl(enterer);
      await enterer.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      await enterer
        .getByRole('dialog', { name: /^Submit / })
        .getByRole('button', { name: 'Submit for approval', exact: true })
        .click();
      await until(enterer, `/payables/bills/${billId}`, 'Awaiting approval');
      billNumber =
        /BILL-\S+/.exec(await enterer.getByRole('heading', { level: 1 }).innerText())?.[0] ?? '';
      expect(billNumber, 'the bill number is on its page').not.toBe('');
      await approveInboxRequest(await as('accountant'), billNumber, 'F12: checked');
      await approveInboxRequest(await as('finance2'), billNumber, 'F12: approved');
      await until(enterer, `/payables/bills/${billId}`, 'Approved');
    });

    const finance = await as('finance');
    await finance.goto('/payables/aging');
    await expect(finance.getByRole('heading', { level: 1, name: 'Payables aging' })).toBeVisible();
    await expect(finance.getByRole('link', { name: 'Due for payment', exact: true })).toBeVisible();
    const vendor = finance.getByRole('link', { name: VENDOR, exact: true }).first();
    await expect(vendor).toBeVisible();
    const href = await vendor.getAttribute('href');
    if (!href) throw new Error('The aging vendor must link to its statement');
    const vendorId = href.split('/').at(-1)!;
    await vendor.click();
    await expect(
      finance.getByRole('heading', { level: 1, name: 'Vendor statement' }),
    ).toBeVisible();
    await expect(finance.getByRole('cell', { name: billNumber, exact: true })).toBeVisible();
    await finance.setViewportSize({ width: 390, height: 844 });
    await fits(finance);
    await capture(finance, 'f12-statement');
    await finance.goto('/payables/due');
    await chooseOption(selectByLabel(finance, 'Vendor'), { label: VENDOR });
    await expect(finance).toHaveURL((url) => url.searchParams.get('vendorId') === vendorId);
    const select = finance.getByRole('checkbox', {
      name: `Select bill ${billNumber}`,
      exact: true,
    });
    await select.check();
    await chooseOption(selectByLabel(finance, 'Pay from'), { index: 0 });
    await fits(finance);
    await capture(finance, 'f12-due');
    await finance.getByRole('button', { name: 'Create payment request', exact: true }).click();
    await expect(finance).toHaveURL(/\/payables\/payment-requests\/[0-9a-f-]{36}$/);
    await expect(finance.getByText('Draft', { exact: true }).first()).toBeVisible();
    await expect(finance.getByText('NPR 1,000.00', { exact: true }).first()).toBeVisible();
    await finance.goto('/payables/aging');
    await fits(finance);
    await capture(finance, 'f12-aging');
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
