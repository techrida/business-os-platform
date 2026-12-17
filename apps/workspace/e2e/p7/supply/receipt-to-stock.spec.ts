// Goods receipt stock posting, serial refusal and reversal (unit S26) against the real QA stack.
import { expect, test, type Page } from '@playwright/test';

import { idFromUrl } from '../../helpers/fixture-flow';
import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import {
  chooseDefaultWarehouse,
  chooseFirstAvailableOption,
  selectByLabel,
} from '../../helpers/select';

test.use({ actionTimeout: 30_000 });

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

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

async function chooseMainWarehouseAndLocations(page: Page, lineNos: readonly number[]) {
  await chooseDefaultWarehouse(selectByLabel(page, 'Warehouse'));
  for (const lineNo of lineNos) {
    await chooseFirstAvailableOption(selectByLabel(page, `Location (line ${lineNo})`));
  }
}

test('receives goods into stock and reverses them', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const run = Date.now();
  const serialOne = `S26-${run}-1`;
  const serialTwo = `S26-${run}-2`;
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  const { page } = founder;
  try {
    const poId = await openAndIssueOrder(page, 'PO-QA-S26');
    await page.goto(`/procurement/receipts/new?po=${encodeURIComponent(poId)}`);
    await page.waitForLoadState('networkidle');
    await chooseMainWarehouseAndLocations(page, [1, 2, 3]);
    await page.getByLabel('Quantity received (line 1)').fill('4');
    await page.getByLabel('Quantity received (line 2)').fill('2');
    await page.getByLabel('Serial numbers (line 2)').fill(`${serialOne}\n${serialTwo}`);
    await page.getByLabel('Quantity received (line 3)').fill('4');
    await page.getByLabel('Batch number (batch 1, line 3)').fill(`B-${run}`);
    await page.getByLabel('Quantity (batch 1, line 3)').fill('3');
    await page.getByRole('button', { name: 'Add batch', exact: true }).click();
    await page.getByLabel('Batch number (batch 2, line 3)').fill(`C-${run}`);
    await page.getByLabel('Quantity (batch 2, line 3)').fill('1');

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await captureBoth(page, `s26-receipt-form-${shortSha}-${run}`);
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.getByRole('button', { name: 'Save draft receipt', exact: true }).click();
    await expect(page).toHaveURL(/\/procurement\/receipts\/[0-9a-f-]{36}\?created=1$/);
    const receiptId = idFromUrl(page);
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText(/^GRN-/);
    const receiptNumber = (await heading.innerText()).trim();

    await page.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
    const confirmDialog = page.getByRole('dialog');
    await confirmDialog.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
    await expect(
      page.getByRole('table', { name: 'Receipt lines' }).getByText('In stock', { exact: true }),
    ).toHaveCount(3);
    await captureBoth(page, `s26-receipt-confirmed-${shortSha}-${run}`);

    await page.goto('/inventory/movements');
    await expect(
      page.getByRole('table', { name: 'Stock movements' }).getByRole('link', {
        name: receiptNumber,
        exact: true,
      }),
    ).toHaveCount(4);

    // The main order has received all two routers. A one-unit QA order gives this duplicate serial
    // a valid remaining quantity, so the check reaches the stock serial register.
    const duplicatePoId = await openAndIssueOrder(page, 'PO-QA-S26-D');
    await page.goto(`/procurement/receipts/new?po=${encodeURIComponent(duplicatePoId)}`);
    await page.waitForLoadState('networkidle');
    await chooseMainWarehouseAndLocations(page, [1]);
    await page.getByLabel('Quantity received (line 1)').fill('1');
    await page.getByLabel('Serial numbers (line 1)').fill(serialOne);
    await page.getByRole('button', { name: 'Save draft receipt', exact: true }).click();
    await expect(
      page.getByText(
        `Serial ${serialOne} is already in stock. It came in on receipt ${receiptNumber}.`,
        { exact: true },
      ),
    ).toBeVisible();

    await page.goto(`/procurement/receipts/${encodeURIComponent(receiptId)}`);
    await page.getByRole('button', { name: 'Reverse receipt', exact: true }).click();
    const reverseDialog = page.getByRole('dialog');
    await reverseDialog.getByLabel('Reason', { exact: true }).fill('S26 QA reversal check');
    await reverseDialog.getByRole('button', { name: 'Reverse receipt', exact: true }).click();
    const reversedNotice = page
      .getByRole('status')
      .filter({ hasText: 'This receipt was reversed' });
    await expect(reversedNotice).toBeVisible();
    await reversedNotice.getByRole('link').click();
    await expect(
      page.getByRole('table', { name: 'Receipt lines' }).getByText('Taken out', { exact: true }),
    ).toHaveCount(3);
  } finally {
    await founder.context.close();
  }
});
