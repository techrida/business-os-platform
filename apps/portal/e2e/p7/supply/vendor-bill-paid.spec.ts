import { expect, test, type Page } from '@playwright/test';

import {
  approveInboxRequest,
  idFromUrl,
  pickFromCombobox,
} from '../../../../workspace/e2e/helpers/fixture-flow';
import { signInAs, type Signed } from '../../../../workspace/e2e/helpers/memo-flow';
import { fillDateField } from '../../../../workspace/e2e/helpers/date-fields';
import { minimalPdf } from '../../../../workspace/e2e/helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../../../workspace/e2e/helpers/select';

const base = process.env.PORTAL_E2E_BASE_URL;
const vendorState = process.env.PORTAL_E2E_VENDOR_STATE;
const workspace = process.env.BOS_E2E_P4_EXIT_WORKSPACE_URL;
const VENDOR = 'Dev Vendor Co';
const reference = `S09-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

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
  await dialog.getByPlaceholder('Anything the requester should know').fill('S09: approved');
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.waitForURL(/\/inbox\?decided=approve/, { timeout: 30_000 });
}

async function recordPayment(page: Page, requestId: string, amount: string): Promise<string> {
  await page.goto(`/payables/payment-requests/${requestId}`);
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record payment' });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
  await fillDateField(page, 'Paid on', today);
  await dialog.getByLabel('Reference', { exact: true }).fill(reference);
  await dialog
    .getByLabel(/^Amount for /)
    .first()
    .fill(amount);
  const proofName = `s09-proof-${reference}.pdf`;
  await dialog.getByLabel('Proof', { exact: true }).setInputFiles({
    name: proofName,
    mimeType: 'application/pdf',
    buffer: minimalPdf('S09 proof'),
  });
  await expect(dialog.getByRole('list', { name: 'Uploaded proof' })).toContainText(proofName, {
    timeout: 60_000,
  });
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
    .filter({ hasText: reference });
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/\/payables\/payouts\/[0-9a-f-]{36}$/);
  return idFromUrl(page);
}

async function confirmPayment(page: Page, payoutId: string): Promise<void> {
  await until(page, `/payables/payouts/${payoutId}`, 'Checks passed');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm' });
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('PV-');
  await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible();
}

async function setPaymentStatus(page: Page, on: boolean): Promise<void> {
  await page.goto('/settings/outbound-messages');
  const box = page.getByRole('checkbox', { name: 'Payment status in the vendor portal' });
  if ((await box.getAttribute('aria-checked')) !== String(on)) {
    await box.click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Changes saved.')).toBeVisible();
  }
  await page.reload();
  await expect(box).toHaveAttribute('aria-checked', String(on));
}

test('E1 a paid bill shows payment details only while payment status is enabled', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  expect(base, 'PORTAL_E2E_BASE_URL is set by .github/workflows/qa.yml').toBeTruthy();
  expect(
    vendorState,
    'PORTAL_E2E_VENDOR_STATE is written by .github/qa/export-ids.sh',
  ).toBeTruthy();
  expect(
    workspace,
    'BOS_E2E_P4_EXIT_WORKSPACE_URL is written by .github/qa/export-ids.sh',
  ).toBeTruthy();

  const opened: Signed[] = [];
  const as = async (key: string): Promise<Page> => {
    const signed = await signInAs(browser, workspace!, key);
    opened.push(signed);
    return signed.page;
  };
  let vendorPage: Page | undefined;
  let closeVendor: (() => Promise<void>) | undefined;
  let founder: Page | undefined;
  let resetPaymentStatus = false;

  try {
    let billId = '';
    let billNumber = '';
    const invoiceNo = `S09-${Date.now()}`;

    await test.step('the Founder keys in a bill for Dev Vendor Co and two approvers approve it', async () => {
      const enterer = await as('founder');
      await enterer.goto('/payables/bills/new');
      await enterer.waitForLoadState('networkidle');
      await pickFromCombobox(enterer, 'Vendor', 'Dev Vendor', VENDOR);
      await enterer.locator('input[name="vendorInvoiceNo"]').fill(invoiceNo);
      await enterer.locator('input[type="file"]').setInputFiles({
        name: `invoice-${invoiceNo}.pdf`,
        mimeType: 'application/pdf',
        buffer: minimalPdf('S09 vendor invoice'),
      });
      await enterer.getByRole('button', { name: 'Upload invoice', exact: true }).click();
      await expect(enterer.getByText('Invoice uploaded').first()).toBeVisible({ timeout: 60_000 });
      await enterer.getByLabel('Quantity', { exact: true }).first().fill('1');
      await enterer.getByLabel('Unit price', { exact: true }).first().fill('10000.00');
      await chooseOption(selectByLabel(enterer, 'VAT'), { index: 1 });
      const account = enterer.getByRole('combobox', { name: 'Expense account', exact: true });
      await account.click();
      await enterer.getByRole('option').first().click();
      await enterer.getByRole('button', { name: 'Create bill', exact: true }).click();
      await expect(enterer).toHaveURL(/\/payables\/bills\/[0-9a-f-]{36}(\?created=1)?$/);
      billId = idFromUrl(enterer);
      await enterer.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      const submit = enterer
        .getByRole('dialog', { name: /^Submit / })
        .getByRole('button', { name: 'Submit for approval', exact: true });
      await submit.click();
      await until(enterer, `/payables/bills/${billId}`, 'Awaiting approval');
      billNumber =
        /BILL-\S+/.exec(await enterer.getByRole('heading', { level: 1 }).innerText())?.[0] ?? '';
      expect(billNumber, 'the bill number is on its page').not.toBe('');
      await approveInboxRequest(await as('accountant'), billNumber, 'S09: checked');
      await approveInboxRequest(await as('finance2'), billNumber, 'S09: approved');
      await until(enterer, `/payables/bills/${billId}`, 'Approved');
    });

    let requestId = '';
    let payAmount = '';
    await test.step('Finance2 drafts the payment request and Finance approves it', async () => {
      // S09 section 11 names Finance as requester and Finance2 as approver. That sequence has no eligible Finance approver:
      // Finance2 approved this bill and payment-request separatedUsers excludes every bill approver. Keep the bill
      // approvals specified by S09 and use F11's valid payment-request actor order instead.
      const finance2 = await as('finance2');
      await finance2.goto(`/payables/payment-requests/new?bill=${billId}`);
      await finance2.waitForLoadState('networkidle');
      const bill = selectByLabel(finance2, 'Bill 1');
      if (!(await bill.innerText()).includes(billNumber)) {
        await chooseOption(bill, { label: billNumber });
      }
      await expect(bill).toContainText(billNumber);
      const amount = finance2.getByLabel('Amount 1');
      if ((await amount.inputValue()) === '') await amount.fill('10000.00');
      payAmount = await amount.inputValue();
      expect(payAmount).not.toBe('');
      const bank = finance2.getByRole('combobox', { name: 'Pay from bank account', exact: true });
      await bank.click();
      await finance2.getByRole('option').first().click();
      await finance2.getByRole('button', { name: 'Review request', exact: true }).click();
      await finance2
        .getByRole('dialog', { name: 'Review the payment request' })
        .getByRole('button', { name: 'Create draft request', exact: true })
        .click();
      await expect(finance2).toHaveURL(/\/payables\/payment-requests\/[0-9a-f-]{36}$/);
      requestId = idFromUrl(finance2);
      await expect(
        finance2.getByText('Verified vendor account snapshot', { exact: true }),
      ).toBeVisible();
      await finance2.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      await finance2
        .getByRole('dialog', { name: 'Submit for approval', exact: true })
        .getByRole('button', { name: 'Submit for approval', exact: true })
        .click();
      await until(finance2, `/payables/payment-requests/${requestId}`, 'Awaiting approval');
      await approveRequest(await as('finance'), requestId);
      await until(finance2, `/payables/payment-requests/${requestId}`, 'Approved');
    });

    await test.step('the Accountant records the payment and Finance confirms the clean proof', async () => {
      const payoutId = await recordPayment(await as('accountant'), requestId, payAmount);
      const finance = await as('finance');
      await confirmPayment(finance, payoutId);
      await until(finance, `/payables/bills/${billId}`, 'Paid');
    });

    founder = await as('founder');
    await test.step('the Founder enables payment status', async () => {
      resetPaymentStatus = true;
      await setPaymentStatus(founder!, true);
    });

    await test.step('the vendor follows its bill from the list and sees confirmed payment details', async () => {
      const context = await browser.newContext({ baseURL: base!, storageState: vendorState! });
      closeVendor = () => context.close();
      vendorPage = await context.newPage();
      await vendorPage.goto('/vendor/bills');
      const row = vendorPage.getByRole('row').filter({ hasText: invoiceNo });
      await expect(row).toBeVisible();
      await row.getByRole('link').click();
      await expect(vendorPage).toHaveURL(/\/vendor\/bills\/[0-9a-f-]{36}$/);
      await expect(vendorPage.getByText('Paid', { exact: true }).first()).toBeVisible();
      await expect(vendorPage.getByText('Paid amount', { exact: true })).toBeVisible();
      await expect(vendorPage.getByText('Last paid on', { exact: true })).toBeVisible();
      await expect(vendorPage.getByText('Tax withheld', { exact: true })).toBeVisible();
      await expect(
        vendorPage.getByRole('columnheader', { name: 'Reference', exact: true }),
      ).toBeVisible();
      await expect(
        vendorPage.getByRole('table').getByRole('row').filter({ hasText: reference }),
      ).toBeVisible();
      await vendorPage.setViewportSize({ width: 390, height: 844 });
      await expect(vendorPage.getByText('Paid', { exact: true }).first()).toBeVisible();
    });

    await test.step('the Founder disables payment status and the vendor sees only the coarse status', async () => {
      await setPaymentStatus(founder!, false);
      resetPaymentStatus = false;
      await vendorPage!.setViewportSize({ width: 1280, height: 844 });
      await vendorPage!.reload();
      await expect(vendorPage!.getByText('Approved for payment', { exact: true })).toBeVisible();
      await expect(vendorPage!.getByText('Paid amount', { exact: true })).toHaveCount(0);
      await expect(vendorPage!.getByText('Last paid on', { exact: true })).toHaveCount(0);
      await expect(vendorPage!.getByRole('heading', { name: 'Payments', exact: true })).toHaveCount(
        0,
      );
      await expect(vendorPage!.getByText(reference, { exact: true })).toHaveCount(0);
    });
  } finally {
    try {
      if (resetPaymentStatus && founder) await setPaymentStatus(founder, false);
    } finally {
      await Promise.all([
        ...opened.map((signed) => signed.context.close()),
        ...(closeVendor ? [closeVendor()] : []),
      ]);
    }
  }
});
