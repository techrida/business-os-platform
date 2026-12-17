// E1: goods received go back to the vendor and the return is settled (unit S35).
import { expect, test, type Page } from '@playwright/test';

import { idFromUrl } from '../../helpers/fixture-flow';
import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import {
  chooseDefaultWarehouse,
  chooseFirstAvailableOption,
  chooseOption,
  selectByLabel,
} from '../../helpers/select';

test.use({ actionTimeout: 30_000 });

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function openAndIssueOrder(page: Page, number: string) {
  await page.goto(`/procurement/orders?q=${encodeURIComponent(number)}`);
  await page.getByRole('link', { name: number, exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Lines' })).toBeVisible();
  const orderId = idFromUrl(page);
  const issue = page.getByRole('button', { name: 'Issue purchase order', exact: true });
  if (await issue.isVisible()) {
    await issue.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Issue purchase order', exact: true }).click();
    await expect(issue).toHaveCount(0, { timeout: 30_000 });
    await expect(dialog).toBeHidden();
  }
  return orderId;
}

async function receiveCable(page: Page, poId: string, quantity: string) {
  await page.goto(`/procurement/receipts/new?po=${encodeURIComponent(poId)}`);
  await page.waitForLoadState('networkidle');
  await chooseDefaultWarehouse(selectByLabel(page, 'Warehouse'));
  await chooseFirstAvailableOption(selectByLabel(page, 'Location (line 1)'));
  await page.getByLabel('Quantity received (line 1)').fill(quantity);
  await page.getByRole('button', { name: 'Save draft receipt', exact: true }).click();
  await expect(page).toHaveURL(/\/procurement\/receipts\/[0-9a-f-]{36}\?created=1$/);
  const receiptId = idFromUrl(page);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(/^GRN-/);
  const receiptNumber = (await heading.innerText()).trim();
  await page.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
  await expect(
    page.getByRole('table', { name: 'Receipt lines' }).getByText('In stock', { exact: true }),
  ).toBeVisible();
  return { receiptId, receiptNumber };
}

test('goods received go back to the vendor and the return is settled', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  const warehouse = await signInAs(browser, app, 'warehouse');
  const procurement = await signInAs(browser, app, 'procurement');
  try {
    let poId = '';
    await test.step('the founder issues the goods order', async () => {
      poId = await openAndIssueOrder(founder.page, 'PO-QA-S35');
    });

    let receiptId = '';
    await test.step('the warehouse receives two cables', async () => {
      const received = await receiveCable(warehouse.page, poId, '2');
      receiptId = received.receiptId;
    });

    let returnUrl = '';
    await test.step('Procurement opens a return to the vendor from the receipt', async () => {
      const page = procurement.page;
      await page.goto(`/procurement/receipts/${encodeURIComponent(receiptId)}`);
      await page.getByRole('link', { name: 'Return to vendor', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Return to vendor' })).toBeVisible();
      await chooseFirstAvailableOption(selectByLabel(page, 'From'));
      await page.getByRole('spinbutton', { name: 'Quantity' }).fill('1');
      await page.getByLabel('Reason').fill('Wrong colour');
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await expect(page).toHaveURL(/\/inventory\/returns\/[0-9a-f-]{36}$/);
      returnUrl = page.url();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Draft return$/);
    });

    await test.step('the warehouse dispatches the return to the vendor', async () => {
      const page = warehouse.page;
      await page.goto(returnUrl);
      await page.getByRole('button', { name: 'Dispatch to vendor', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Dispatch to the vendor' });
      await dialog.getByRole('button', { name: 'Dispatch', exact: true }).click();
      await expect(page.getByText('Dispatched', { exact: true }).first()).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Return RTV/);
    });

    let replacementReceiptNumber = '';
    await test.step('the founder confirms a replacement receipt of one on the same order', async () => {
      const replacement = await receiveCable(founder.page, poId, '1');
      replacementReceiptNumber = replacement.receiptNumber;
    });

    await test.step('Procurement settles the return by the replacement receipt', async () => {
      const page = procurement.page;
      await page.goto(returnUrl);
      await page.getByRole('button', { name: 'Settle', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Settle this return' });
      await dialog.getByRole('radio', { name: 'Replacement receipt' }).click();
      await chooseOption(selectByLabel(dialog, 'Replacement receipt'), {
        label: new RegExp(escapeRegExp(replacementReceiptNumber)),
      });
      await dialog.getByRole('button', { name: 'Settle', exact: true }).click();
      await expect(page.getByText('Settled', { exact: true }).first()).toBeVisible();
    });

    await test.step('the new vendor return page fits a 390 px phone', async () => {
      const page = procurement.page;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/inventory/returns/new-vendor?receiptId=${encodeURIComponent(receiptId)}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Return to vendor' })).toBeVisible();
      await fits(page);
    });
  } finally {
    await Promise.all([
      founder.context.close(),
      warehouse.context.close(),
      procurement.context.close(),
    ]);
  }
});
