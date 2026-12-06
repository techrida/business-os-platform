import { expect, test, type Page } from '@playwright/test';

import { approveInboxRequest, idFromUrl, pickFromCombobox } from '../../helpers/fixture-flow';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../helpers/select';

/**
 * F11 vendor payment recording in a browser. A bill of 1,000.00 is requested for payment through the review dialog,
 * approved, then paid in two parts: each part is recorded by the Accountant with a proof file and confirmed by a
 * Finance user who did not record it. The recorder never sees Confirm. The stack is shared, so every run makes its
 * own bill (a unique vendor invoice number) and reads only the records it made.
 */
test.use({ actionTimeout: 30_000 });

const VENDOR = 'Dev Vendor Co';
const run = Math.random().toString(36).slice(2, 8).toUpperCase();

/** Opens `path` again until `text` shows: background work (a scan, a projection) lands a moment later. */
async function until(page: Page, path: string, text: string | RegExp): Promise<void> {
  await expect(async () => {
    await page.goto(path);
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
}

/** Records one payment of `amount` on the request as the signed-in person, with a proof file, and returns its id. */
async function recordPayment(page: Page, requestId: string, amount: string): Promise<string> {
  await page.goto(`/payables/payment-requests/${requestId}`);
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record payment' });
  await dialog.getByLabel('Reference', { exact: true }).fill(`E2E-${run}-${amount}`);
  await dialog.getByLabel(/^Amount for /).first().fill(amount);
  await dialog.getByLabel('Proof', { exact: true }).setInputFiles({
    name: `proof-${amount}.pdf`,
    mimeType: 'application/pdf',
    buffer: minimalPdf(`F11 proof of ${amount}`),
  });
  await expect(dialog.getByRole('list', { name: 'Uploaded proof' })).toContainText(
    `proof-${amount}.pdf`,
    { timeout: 60_000 },
  );
  await dialog.getByRole('button', { name: 'Record payment', exact: true }).click();
  await expect(
    dialog.getByText(
      'The payment was recorded. A second person must confirm it before the bill is marked paid.',
    ),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  const row = page
    .getByRole('table', { name: 'Payments' })
    .getByRole('row')
    .filter({ hasText: `E2E-${run}-${amount}` });
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/\/payables\/payouts\/[0-9a-f-]{36}$/);
  return idFromUrl(page);
}

/** Confirms a recorded payout, waiting until its proof has passed the virus scan. */
async function confirmPayment(page: Page, payoutId: string): Promise<void> {
  await until(page, `/payables/payouts/${payoutId}`, 'Clean');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm' });
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('PV-');
  await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible();
}

test('E1 a bill is paid in two parts through recorded and confirmed payments', async ({
  browser,
  baseURL,
}) => {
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
    await test.step('a bill of 1,000.00 is entered, submitted and approved', async () => {
      const enterer = await as('founder');
      await enterer.goto('/payables/bills/new');
      await enterer.waitForLoadState('networkidle');
      await pickFromCombobox(enterer, 'Vendor', 'Dev Vendor', VENDOR);
      await enterer.locator('input[name="vendorInvoiceNo"]').fill(`F11-${run}`);
      await enterer.locator('input[type="file"]').setInputFiles({
        name: 'invoice.pdf',
        mimeType: 'application/pdf',
        buffer: minimalPdf('F11 vendor invoice'),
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
      await approveInboxRequest(await as('accountant'), billNumber, 'F11: checked');
      await approveInboxRequest(await as('finance2'), billNumber, 'F11: approved');
    });

    let requestId = '';
    await test.step('Finance drafts the request through the review dialog; finance2 approves it', async () => {
      const finance = await as('finance');
      await finance.goto(`/payables/payment-requests/new?bill=${billId}`);
      await finance.waitForLoadState('networkidle');
      const bill = selectByLabel(finance, 'Bill 1');
      if (!(await bill.innerText()).includes(billNumber)) {
        await chooseOption(bill, { label: billNumber });
      }
      await expect(bill).toContainText(billNumber);
      await finance.getByLabel('Amount 1').fill('1000.00');
      const bank = finance.getByRole('combobox', { name: 'Pay from bank account', exact: true });
      await bank.click();
      await finance.getByRole('option').first().click();
      await finance.getByRole('button', { name: 'Review request', exact: true }).click();
      await finance
        .getByRole('dialog', { name: 'Review the payment request' })
        .getByRole('button', { name: 'Create draft request', exact: true })
        .click();
      await expect(finance).toHaveURL(/\/payables\/payment-requests\/[0-9a-f-]{36}$/);
      requestId = idFromUrl(finance);
      await finance.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      await finance
        .getByRole('dialog', { name: 'Submit for approval', exact: true })
        .getByRole('button', { name: 'Submit for approval', exact: true })
        .click();
      await until(finance, `/payables/payment-requests/${requestId}`, 'Awaiting approval');
      await approveInboxRequest(await as('finance2'), VENDOR, 'F11: pay it');
      await until(finance, `/payables/payment-requests/${requestId}`, 'Approved');
    });

    const accountant = await as('accountant');
    const finance = await as('finance');
    const finance2 = await as('finance2');

    let first = '';
    await test.step('the Accountant records 400.00 and is not offered Confirm', async () => {
      first = await recordPayment(accountant, requestId, '400.00');
      await expect(accountant.getByText('Recorded', { exact: true }).first()).toBeVisible();
      await expect(accountant.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0);
    });

    await test.step('Finance confirms it from the recorded list; the request is part paid', async () => {
      await finance.goto('/payables/payouts?status=recorded');
      await expect(finance.getByRole('heading', { level: 1, name: 'Payments made' })).toBeVisible();
      await expect(
        finance.locator(`a[href="/payables/payouts/${first}"]`).first(),
      ).toBeVisible();
      await confirmPayment(finance, first);
      await finance.goto(`/payables/payment-requests/${requestId}`);
      await expect(finance.getByText('Partly paid', { exact: true }).first()).toBeVisible();
      await expect(finance.getByText('Paid NPR 400.00 of NPR 1,000.00')).toBeVisible();
    });

    await test.step('the rest is recorded and confirmed by another person; request and bill are paid', async () => {
      const second = await recordPayment(accountant, requestId, '600.00');
      await confirmPayment(finance2, second);
      await finance2.goto(`/payables/payment-requests/${requestId}`);
      await expect(finance2.getByText('Paid', { exact: true }).first()).toBeVisible();
      await finance2.goto(`/payables/bills/${billId}`);
      await expect(finance2.getByText('Paid', { exact: true }).first()).toBeVisible();
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('E2 payouts pages fit a phone', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const page = finance.page;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/payables/payouts');
    await expect(page.getByRole('heading', { level: 1, name: 'Payments made' })).toBeVisible();
    await fits(page);
    await capture(page, 'f11-payouts-list');
    // E1 runs first in this file and leaves two payouts, so the list has a row to open.
    await page.locator('a[href^="/payables/payouts/"]').first().click();
    await expect(page).toHaveURL(/\/payables\/payouts\/[0-9a-f-]{36}$/);
    await fits(page);
    await capture(page, 'f11-payout-detail');
  } finally {
    await finance.context.close();
  }
});
