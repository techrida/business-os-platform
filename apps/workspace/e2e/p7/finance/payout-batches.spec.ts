import { expect, test, type Page } from '@playwright/test';

import { approveInboxRequest, idFromUrl, pickFromCombobox } from '../../helpers/fixture-flow';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../helpers/select';

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 30_000 });

const VENDOR = 'Dev Vendor Co';

let batchId = '';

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
  await dialog.getByPlaceholder('Anything the requester should know').fill('F14: pay it');
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.waitForURL(/\/inbox\?decided=approve/, { timeout: 30_000 });
}

async function recordPayment(
  page: Page,
  requestId: string,
  run: string,
  amount: string,
): Promise<string> {
  await page.goto(`/payables/payment-requests/${requestId}`);
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Record payment' });
  const ref = `E2E-F14-${run}-${amount}`;
  await dialog.getByLabel('Reference', { exact: true }).fill(ref);
  await dialog
    .getByLabel(/^Amount for /)
    .first()
    .fill(amount);
  const filename = `proof-f14-${amount}.pdf`;
  await dialog.getByLabel('Proof', { exact: true }).setInputFiles({
    name: filename,
    mimeType: 'application/pdf',
    buffer: minimalPdf(`F14 proof of ${amount}`),
  });
  await expect(dialog.getByRole('list', { name: 'Uploaded proof' })).toContainText(filename, {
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
    .filter({ hasText: ref });
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/\/payables\/payouts\/[0-9a-f-]{36}$/);
  return idFromUrl(page);
}

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      cells.push(cell);
      cell = '';
    } else if (character !== undefined) {
      cell += character;
    }
  }
  cells.push(cell);
  return cells;
}

async function readDownload(page: Page): Promise<string> {
  const downloadReady = page.waitForEvent('download');
  await page.getByRole('link', { name: /Download bank file/ }).click();
  const download = await downloadReady;
  const stream = await download.createReadStream();
  if (stream === null) throw new Error('Bank file download did not provide a readable stream.');
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of stream) {
    if (typeof chunk === 'string') text += chunk;
    else if (chunk instanceof Uint8Array) text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

test('E1 exports a bank file and confirms the outcomes for two payments', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(600_000);
  const base = baseURL ?? 'https://app.localhost';
  const run = Math.random().toString(36).slice(2, 8).toUpperCase();
  const opened: Signed[] = [];
  const as = async (key: string): Promise<Page> => {
    const signed = await signInAs(browser, base, key);
    opened.push(signed);
    return signed.page;
  };
  try {
    let billId = '';
    let billNumber = '';
    await test.step('enter and approve a bill of 1,000.00', async () => {
      const enterer = await as('founder');
      await enterer.goto('/payables/bills/new');
      await enterer.waitForLoadState('networkidle');
      await pickFromCombobox(enterer, 'Vendor', 'Dev Vendor', VENDOR);
      await enterer.locator('input[name="vendorInvoiceNo"]').fill(`F14-${run}`);
      await enterer.locator('input[type="file"]').setInputFiles({
        name: 'invoice.pdf',
        mimeType: 'application/pdf',
        buffer: minimalPdf('F14 vendor invoice'),
      });
      await enterer.getByRole('button', { name: 'Upload invoice', exact: true }).click();
      await expect(enterer.getByText('Invoice uploaded').first()).toBeVisible({ timeout: 60_000 });
      await enterer.getByLabel('Quantity', { exact: true }).first().fill('1');
      await enterer.getByLabel('Unit price', { exact: true }).first().fill('1000.00');
      await chooseOption(selectByLabel(enterer, 'VAT'), { label: /exempt|zero|no vat/i });
      const expenseAccount = enterer.getByRole('combobox', {
        name: 'Expense account',
        exact: true,
      });
      await expenseAccount.click();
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
      await approveInboxRequest(await as('accountant'), billNumber, 'F14: checked');
      await approveInboxRequest(await as('finance2'), billNumber, 'F14: approved');
    });

    let requestId = '';
    await test.step('draft, submit and approve the payment request', async () => {
      const finance2 = await as('finance2');
      await finance2.goto(`/payables/payment-requests/new?bill=${billId}`);
      await finance2.waitForLoadState('networkidle');
      const bill = selectByLabel(finance2, 'Bill 1');
      if (!(await bill.innerText()).includes(billNumber)) {
        await chooseOption(bill, { label: billNumber });
      }
      await expect(bill).toContainText(billNumber);
      await finance2.getByLabel('Amount 1').fill('1000.00');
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
      await finance2.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      await finance2
        .getByRole('dialog', { name: 'Submit for approval', exact: true })
        .getByRole('button', { name: 'Submit for approval', exact: true })
        .click();
      await until(finance2, `/payables/payment-requests/${requestId}`, 'Awaiting approval');
      await approveRequest(await as('finance'), requestId);
      await until(finance2, `/payables/payment-requests/${requestId}`, 'Approved');
    });

    const preparer = await as('accountant');
    const finance = await as('finance');
    let firstPayoutId = '';
    let secondPayoutId = '';
    await test.step('record two bank transfers with clean proof files', async () => {
      firstPayoutId = await recordPayment(preparer, requestId, run, '400.00');
      secondPayoutId = await recordPayment(preparer, requestId, run, '600.00');
      await until(preparer, `/payables/payouts/${firstPayoutId}`, 'Checks passed');
      await until(preparer, `/payables/payouts/${secondPayoutId}`, 'Checks passed');
    });

    await preparer.goto('/payables/batches');
    await expect(
      preparer.getByRole('heading', { level: 1, name: 'Payment batches' }),
    ).toBeVisible();
    await preparer.getByRole('button', { name: 'New batch', exact: true }).click();
    const createDialog = preparer.getByRole('dialog', { name: 'New payment batch' });
    const account = createDialog.getByLabel('Paying account', { exact: true });
    const accountValues = await account
      .locator('option')
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value).filter(Boolean),
      );
    const payments = createDialog.locator('input[name="payoutIds"]');
    const firstBox = createDialog.locator(`input[name="payoutIds"][value="${firstPayoutId}"]`);
    const secondBox = createDialog.locator(`input[name="payoutIds"][value="${secondPayoutId}"]`);
    let chosen = false;
    for (const accountId of accountValues) {
      await account.selectOption(accountId);
      if (
        (await payments.count()) >= 2 &&
        (await firstBox.count()) === 1 &&
        (await secondBox.count()) === 1
      ) {
        chosen = true;
        break;
      }
    }
    expect(
      chosen,
      'the QA stack has at least two recorded, unbatched bank transfers on one active account',
    ).toBe(true);
    await firstBox.check();
    await secondBox.check();
    await createDialog.getByRole('button', { name: 'Create batch', exact: true }).click();
    await expect(preparer).toHaveURL(/\/payables\/batches\/[0-9a-f-]{36}$/);
    batchId = idFromUrl(preparer);

    await expect(preparer.getByText('Format not confirmed by the bank').first()).toBeVisible();
    await preparer.getByRole('button', { name: 'Export bank file', exact: true }).click();
    const exportDialog = preparer.getByRole('dialog', { name: 'Export bank file' });
    await exportDialog.getByRole('button', { name: 'Export bank file', exact: true }).click();
    await expect(exportDialog.getByText('The bank file is ready to download.')).toBeVisible();
    await exportDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await until(preparer, `/payables/batches/${batchId}`, 'Download bank file');

    const rawLines = (await readDownload(preparer)).trimEnd().split(/\r?\n/);
    const rows = rawLines.map(parseCsvRow);
    expect(rawLines[0]).toBe('"Format not confirmed by the bank"');
    expect(rows[1]?.slice(0, 2)).toEqual(['Batch', 'Line']);
    expect(rows[2]?.slice(0, 2)).toEqual([expect.any(String), '1']);
    expect(rows[3]?.slice(0, 2)).toEqual([expect.any(String), '2']);
    expect(rows).toHaveLength(4);
    for (const row of rows.slice(2)) expect(row[3]).toMatch(/^[A-Za-z0-9]{4}$/);

    await finance.goto(`/payables/batches/${batchId}`);
    await finance.getByRole('button', { name: 'Confirm the batch', exact: true }).click();
    const confirmDialog = finance.getByRole('dialog', { name: 'Confirm the batch' });
    const bankReferences = confirmDialog.getByLabel('Bank reference', { exact: true });
    await bankReferences.nth(0).fill(`F14-${batchId.slice(0, 8)}-1`);
    await bankReferences.nth(1).fill(`F14-${batchId.slice(0, 8)}-2`);
    await confirmDialog.getByRole('button', { name: 'Confirm the batch', exact: true }).click();
    await expect(confirmDialog.getByText('The batch was confirmed.')).toBeVisible();
    await confirmDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await until(finance, `/payables/batches/${batchId}`, /PV-/);
    const payoutLinks = finance
      .getByRole('table', { name: 'Payments in this batch' })
      .getByRole('link');
    await expect(payoutLinks).toHaveCount(2);
    for (const link of await payoutLinks.all()) await expect(link).toContainText('PV-');
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});

test('E2 payment batch list and detail fit a phone', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  expect(batchId, 'E1 creates the payment batch used by the phone check').not.toBe('');
  const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const page = signed.page;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/payables/batches');
    await expect(page.getByRole('heading', { level: 1, name: 'Payment batches' })).toBeVisible();
    await fits(page);
    await capture(page, 'f14-payment-batches-list');
    await page.goto(`/payables/batches/${batchId}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Batch details' })).toBeVisible();
    await fits(page);
    await capture(page, 'f14-payment-batch-detail');
  } finally {
    await signed.context.close();
  }
});
