import { expect, test, type Page } from '@playwright/test';

import { approveInboxRequest, idFromUrl } from '../../helpers/fixture-flow';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../helpers/select';

/** F13's seeded, issued NPR order for Dev Vendor Co, with a 20% advance share. */
const ORDER_ID = 'f1300000-0000-4000-8000-000000000003';
const ORDER_NUMBER = 'PO-QA-P7-F13-ADV';
const run = Math.random().toString(36).slice(2, 8).toUpperCase();

test.use({ actionTimeout: 30_000 });

async function until(page: Page, path: string, text: string | RegExp): Promise<void> {
  await expect(async () => {
    await page.goto(path);
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
}

async function approveRequest(page: Page, requestId: string): Promise<void> {
  await page.goto(`/payables/payment-requests/${requestId}`);
  await page.getByRole('link', { name: 'Open the approval request', exact: true }).click();
  await page.waitForURL(/\/inbox\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve request' });
  await dialog.getByPlaceholder('Anything the requester should know').fill('F13: advance approved');
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.waitForURL(/\/inbox\?decided=approve/, { timeout: 30_000 });
}

async function recordAdvance(page: Page, requestId: string): Promise<string> {
  await page.goto(`/payables/payment-requests/${requestId}`);
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record payment' });
  await dialog.getByLabel('Reference', { exact: true }).fill(`F13-${run}`);
  await dialog.getByLabel(/^Amount for Advance$/).fill('15000.00');
  await dialog.getByLabel('Proof', { exact: true }).setInputFiles({
    name: `f13-advance-${run}.pdf`,
    mimeType: 'application/pdf',
    buffer: minimalPdf('F13 vendor advance payment proof'),
  });
  await expect(dialog.getByRole('list', { name: 'Uploaded proof' })).toContainText(
    `f13-advance-${run}.pdf`,
    { timeout: 60_000 },
  );
  await dialog.getByRole('button', { name: 'Record payment', exact: true }).click();
  await expect(dialog.getByText(/payment was recorded/i)).toBeVisible();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  const row = page
    .getByRole('table', { name: 'Payments' })
    .getByRole('row')
    .filter({ hasText: `F13-${run}` });
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/\/payables\/payouts\/[0-9a-f-]{36}$/);
  return idFromUrl(page);
}

async function confirmPayout(page: Page, payoutId: string): Promise<void> {
  await until(page, `/payables/payouts/${payoutId}`, 'Checks passed');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm' });
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible();
}

test('E1 finance requests, pays and applies a vendor advance', async ({ browser, baseURL }) => {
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
    await test.step('the warehouse receives the two goods being billed', async () => {
      const warehouse = await as('warehouse');
      await warehouse.goto(`/procurement/receipts/new?po=${ORDER_ID}`);
      await warehouse.waitForLoadState('networkidle');
      await warehouse.getByLabel('Quantity received (line 1)').fill('1');
      await warehouse.getByLabel('Quantity received (line 2)').fill('1');
      await warehouse.getByRole('button', { name: 'Save draft receipt', exact: true }).click();
      await expect(warehouse).toHaveURL(/\/procurement\/receipts\/[0-9a-f-]{36}\?created=1$/);
      await warehouse.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
      const dialog = warehouse.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
      const done = dialog.getByRole('button', { name: 'Done', exact: true });
      const confirmButton = warehouse.getByRole('button', { name: 'Confirm receipt', exact: true });
      await expect
        .poll(async () => (await done.isVisible()) || (await confirmButton.count()) === 0, {
          timeout: 30_000,
        })
        .toBe(true);
      if (await done.isVisible()) {
        await done.click();
      }
      await expect(confirmButton).toHaveCount(0, { timeout: 30_000 });
      await expect(warehouse.getByText('Confirmed', { exact: true }).first()).toBeVisible();
    });

    await test.step('an approved 20,000.00 bill exists on the seeded advance order', async () => {
      const enterer = await as('founder');
      await enterer.goto(`/payables/bills/new?po=${ORDER_ID}`);
      await enterer.waitForLoadState('networkidle');
      await expect(enterer.getByRole('heading', { level: 1, name: 'New bill' })).toBeVisible();
      await expect(
        enterer.getByRole('heading', { level: 2, name: new RegExp(ORDER_NUMBER) }),
      ).toBeVisible();
      await enterer.locator('input[name="vendorInvoiceNo"]').fill(`F13-${run}`);
      await enterer.locator('input[type="file"]').setInputFiles({
        name: `f13-invoice-${run}.pdf`,
        mimeType: 'application/pdf',
        buffer: minimalPdf('F13 vendor invoice'),
      });
      await enterer.getByRole('button', { name: 'Upload invoice', exact: true }).click();
      await expect(enterer.getByText('Invoice uploaded').first()).toBeVisible({ timeout: 60_000 });
      await enterer.getByLabel('Quantity', { exact: true }).nth(0).fill('1');
      await enterer.getByLabel('Unit price', { exact: true }).nth(0).fill('9999.99');
      await enterer.getByLabel('Quantity', { exact: true }).nth(1).fill('1');
      await enterer.getByLabel('Unit price', { exact: true }).nth(1).fill('7699.12');
      await chooseOption(selectByLabel(enterer, 'VAT').nth(0), { label: /VAT13|13%/i });
      await chooseOption(selectByLabel(enterer, 'VAT').nth(1), { label: /VAT13|13%/i });
      for (const index of [0, 1]) {
        const account = enterer
          .getByRole('combobox', { name: 'Expense account', exact: true })
          .nth(index);
        await account.click();
        await enterer.getByRole('option').first().click();
      }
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
      await approveInboxRequest(await as('accountant'), billNumber, 'F13: bill checked');
      await approveInboxRequest(await as('finance2'), billNumber, 'F13: bill approved');
    });

    let requestId = '';
    await test.step('Finance requests 15,000.00 against the 20% order share and finance2 approves it', async () => {
      const finance = await as('finance');
      await finance.goto('/payables/payment-requests');
      await finance.getByRole('link', { name: 'Request an advance', exact: true }).click();
      await expect(finance).toHaveURL(/\/payables\/payment-requests\/new-advance$/);
      await chooseOption(selectByLabel(finance, 'Purchase order'), { label: ORDER_NUMBER });
      await finance.getByLabel('Amount', { exact: true }).fill('15000.00');
      const bank = selectByLabel(finance, 'Pay from');
      await bank.click();
      await finance.getByRole('option').first().click();
      await finance.getByRole('button', { name: 'Create draft advance', exact: true }).click();
      await expect(finance).toHaveURL(/\/payables\/payment-requests\/[0-9a-f-]{36}$/);
      requestId = idFromUrl(finance);
      await finance.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      await finance
        .getByRole('dialog', { name: 'Submit for approval', exact: true })
        .getByRole('button', { name: 'Submit for approval', exact: true })
        .click();
      await until(finance, `/payables/payment-requests/${requestId}`, 'Awaiting approval');
      await approveRequest(await as('finance2'), requestId);
      await until(finance, `/payables/payment-requests/${requestId}`, 'Approved');
      await expect(finance.getByText('This is an advance on a purchase order.')).toBeVisible();
    });

    let payoutId = '';
    await test.step('Finance records the advance and finance2 confirms it', async () => {
      payoutId = await recordAdvance(await as('finance'), requestId);
      await confirmPayout(await as('finance2'), payoutId);
    });

    await test.step('the payout shows the open advance and sets it against the vendor bill', async () => {
      const finance = await as('finance');
      await finance.goto(`/payables/payouts/${payoutId}`);
      await expect(finance.getByText('Advance', { exact: true }).first()).toBeVisible();
      await expect(finance.getByText('Still open', { exact: true })).toBeVisible();
      await expect(finance.getByText('15,000.00').first()).toBeVisible();
      const bill = selectByLabel(finance, 'Bill');
      await chooseOption(bill, { label: billNumber });
      await finance.getByLabel('Amount', { exact: true }).fill('15000.00');
      await finance.getByRole('button', { name: 'Set against bill', exact: true }).click();
      await expect(
        finance.getByText('This advance is fully set against bills.', { exact: true }),
      ).toBeVisible({
        timeout: 60_000,
      });
    });
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
