import { expect, test, type Page } from '@playwright/test';

import { approveInboxRequest, idFromUrl, pickFromCombobox } from '../../helpers/fixture-flow';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { minimalPdf } from '../../helpers/pdf-fixture';
import { chooseOption, selectByLabel } from '../../helpers/select';

/**
 * F12 payables aging, due list and vendor statement in a browser. A vendor's verified bank account and an approved
 * bill of 1,000.00 are set up through the screens the business rules require (Procurement proposes, Finance verifies,
 * the Founder keys the bill in, two other people approve it); then Finance reads the aging, opens the vendor
 * statement, filters the due list by the vendor and builds one draft payment request from it. The stack is shared, so
 * every run makes its own bill (a unique vendor invoice number) and reads only what it made.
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

async function openVendor(page: Page): Promise<void> {
  await page.goto('/vendors');
  await page.getByRole('link', { name: VENDOR }).first().click();
  await expect(page).toHaveURL(/\/vendors\/[0-9a-f-]{36}/);
  await expect(page.getByRole('heading', { level: 1, name: VENDOR })).toBeVisible();
}

test('E1 finance sees the aging, builds a request from the due list and opens the statement', async ({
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
    await test.step('the vendor has a verified bank account', async () => {
      const procurement = await as('procurement');
      await openVendor(procurement);
      // A shared stack may already hold the account (one active account per vendor); only propose when it does not.
      if ((await procurement.getByText('Verified, in use').count()) === 0) {
        await procurement.getByLabel('Bank', { exact: true }).fill('QA Fixture Bank');
        await procurement.getByLabel('Account name').fill(VENDOR);
        await procurement.getByLabel('Account number').fill('0011 2233 4455');
        await procurement.getByRole('button', { name: 'Propose bank account' }).click();
        await expect(procurement.getByText('Account ending').first()).toBeVisible();
        const finance = await as('finance');
        await openVendor(finance);
        await finance.getByLabel('Call-back evidence').setInputFiles({
          name: 'callback-evidence.pdf',
          mimeType: 'application/pdf',
          buffer: minimalPdf('F12 fixture call-back evidence'),
        });
        const verify = finance.getByRole('button', { name: 'Verify account', exact: true });
        await expect(async () => {
          if (await verify.isVisible()) await verify.click();
          await expect(finance.getByText('Verified, in use')).toBeVisible({ timeout: 15_000 });
        }).toPass({ timeout: 180_000 });
      }
    });

    let billId = '';
    let billNumber = '';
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
      // No VAT, so the bill's payable total is the 1,000.00 the aging and the due list show.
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
      await until(await as('finance2'), `/payables/bills/${billId}`, 'Approved');
    });

    const finance = await as('finance');
    await test.step('1: the aging shows the two Payments tabs and the vendor row', async () => {
      await finance.goto('/payables/aging');
      await expect(
        finance.getByRole('heading', { level: 1, name: 'Payables aging' }),
      ).toBeVisible();
      // The Payments hub's own tabs, both ready once this unit ships.
      await expect(
        finance.getByRole('link', { name: 'Due for payment', exact: true }),
      ).toBeVisible();
      await expect(
        finance.getByRole('link', { name: 'Payables aging', exact: true }),
      ).toBeVisible();
      const row = finance
        .getByRole('table', { name: /Payables aging as of/ })
        .getByRole('row')
        .filter({ hasText: VENDOR });
      await expect(row.first()).toBeVisible();
    });

    await test.step('2: the vendor link opens the statement with the bill line', async () => {
      const row = finance
        .getByRole('table', { name: /Payables aging as of/ })
        .getByRole('row')
        .filter({ hasText: VENDOR })
        .first();
      await row.getByRole('link', { name: VENDOR }).click();
      await expect(finance).toHaveURL(/\/payables\/vendors\/[0-9a-f-]{36}/);
      await expect(
        finance.getByRole('heading', { level: 1, name: 'Vendor statement' }),
      ).toBeVisible();
      await expect(finance.getByText(billNumber).first()).toBeVisible();
    });

    await test.step('3: the due list filters by the vendor', async () => {
      await finance.goto('/payables/due');
      await expect(
        finance.getByRole('heading', { level: 1, name: 'Due for payment' }),
      ).toBeVisible();
      await chooseOption(selectByLabel(finance, 'Vendor'), { label: VENDOR });
      await finance.getByRole('button', { name: 'Show bills', exact: true }).click();
      await expect(finance.getByText(billNumber).first()).toBeVisible();
    });

    await test.step('4: tick the bill, choose Pay from and create the draft request', async () => {
      const row = finance
        .getByRole('table', { name: 'Bills due for payment' })
        .getByRole('row')
        .filter({ hasText: billNumber })
        .first();
      await row.getByRole('checkbox').check();
      await chooseOption(selectByLabel(finance, 'Pay from'), { index: 0 });
      await finance.getByRole('button', { name: 'Create payment request', exact: true }).click();
      await expect(finance).toHaveURL(/\/payables\/payment-requests\/[0-9a-f-]{36}$/, {
        timeout: 60_000,
      });
      await expect(finance.getByText('NPR 1,000.00').first()).toBeVisible();
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
