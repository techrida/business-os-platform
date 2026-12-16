import { expect, test, type Page } from '@playwright/test';

import { approveInboxRequest, idFromUrl, pickFromCombobox } from '../../helpers/fixture-flow';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../helpers/select';

test.use({ actionTimeout: 30_000 });

const VENDOR = 'Dev Vendor Co';
const run = Math.random().toString(36).slice(2, 8).toUpperCase();

async function until(page: Page, path: string, text: string | RegExp): Promise<void> {
  await expect(async () => {
    await page.goto(path);
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
}

test('E1 Finance keys and approves a vendor credit note', async ({ browser, baseURL }) => {
  test.setTimeout(900_000);
  const base = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  const as = async (key: string): Promise<Page> => {
    const signed = await signInAs(browser, base, key);
    opened.push(signed);
    return signed.page;
  };

  try {
    let billId = '';
    let billNumber = '';

    await test.step('enter, submit and approve an NPR bill', async () => {
      const enterer = await as('founder');
      await enterer.goto('/payables/bills/new');
      await enterer.waitForLoadState('networkidle');
      await pickFromCombobox(enterer, 'Vendor', 'Dev Vendor', VENDOR);
      await enterer.locator('input[name="vendorInvoiceNo"]').fill(`F15-BILL-${run}`);
      await enterer.locator('input[type="file"]').setInputFiles({
        name: 'bill-invoice.pdf',
        mimeType: 'application/pdf',
        buffer: minimalPdf('F15 vendor bill invoice'),
      });
      await enterer.getByRole('button', { name: 'Upload invoice', exact: true }).click();
      await expect(enterer.getByText('Invoice uploaded').first()).toBeVisible({ timeout: 60_000 });
      await enterer.getByLabel('Quantity', { exact: true }).first().fill('1');
      await enterer.getByLabel('Unit price', { exact: true }).first().fill('1000.00');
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
      await approveInboxRequest(await as('accountant'), billNumber, 'F15 bill check');
      await approveInboxRequest(await as('finance2'), billNumber, 'F15 bill approved');
      await until(enterer, `/payables/bills/${billId}`, 'Approved');
    });

    let noteId = '';
    let noteNumber = '';

    await test.step('key and submit a vendor credit note against that bill', async () => {
      const enterer = await as('founder');
      await enterer.goto('/payables/bills/new');
      await enterer.waitForLoadState('networkidle');
      await pickFromCombobox(enterer, 'Vendor', 'Dev Vendor', VENDOR);
      await chooseOption(selectByLabel(enterer, 'Kind'), { label: 'Credit note' });
      await chooseOption(selectByLabel(enterer, 'Credited bill'), {
        label: new RegExp(billNumber),
      });
      await enterer.locator('input[name="vendorInvoiceNo"]').fill(`F15-CN-${run}`);
      await enterer.locator('input[type="file"]').setInputFiles({
        name: 'credit-note.pdf',
        mimeType: 'application/pdf',
        buffer: minimalPdf('F15 vendor credit note'),
      });
      await enterer.getByRole('button', { name: 'Upload invoice', exact: true }).click();
      await expect(enterer.getByText('Invoice uploaded').first()).toBeVisible({ timeout: 60_000 });
      await enterer.getByLabel('Quantity', { exact: true }).first().fill('1');
      await enterer.getByLabel('Unit price', { exact: true }).first().fill('200.00');
      await chooseOption(selectByLabel(enterer, 'VAT'), { label: /exempt|zero|no vat/i });
      const account = enterer.getByRole('combobox', { name: 'Expense account', exact: true });
      await account.click();
      await enterer.getByRole('option').first().click();
      await enterer.getByRole('button', { name: 'Create bill', exact: true }).click();
      await expect(enterer).toHaveURL(/\/payables\/bills\/[0-9a-f-]{36}(\?created=1)?$/);
      noteId = idFromUrl(enterer);
      await enterer.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      await enterer
        .getByRole('dialog', { name: /^Submit / })
        .getByRole('button', { name: 'Submit for approval', exact: true })
        .click();
      await until(enterer, `/payables/bills/${noteId}`, 'Awaiting approval');
      const heading = await enterer.getByRole('heading', { level: 1 }).innerText();
      noteNumber = /[A-Z]+-\S+/.exec(heading.replace(/^Credit note\s+/, ''))?.[0] ?? '';
      expect(noteNumber, 'the credit note number is on its page').not.toBe('');
    });

    await test.step('second finance user approves the credit note and settles part of the bill', async () => {
      await approveInboxRequest(await as('accountant'), noteNumber, 'F15 note check');
      await approveInboxRequest(await as('finance2'), noteNumber, 'F15 note approved');

      const finance = await as('finance');
      await until(finance, `/payables/bills/${noteId}`, 'Approved');
      await expect(finance.getByRole('heading', { level: 1 })).toContainText('Credit note');
      await expect(finance.getByText('Credits bill', { exact: true })).toBeVisible();
      await expect(finance.getByRole('link', { name: billNumber })).toBeVisible();

      await until(finance, `/payables/bills/${billId}`, 'Partly paid');
      await finance.setViewportSize({ width: 390, height: 844 });
      await fits(finance);
      await capture(finance, 'f15-bill-partly-paid');
      await finance.goto(`/payables/bills/${noteId}`);
      await expect(finance.getByRole('heading', { level: 1 })).toContainText('Credit note');
      await fits(finance);
      await capture(finance, 'f15-credit-note-detail');
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
