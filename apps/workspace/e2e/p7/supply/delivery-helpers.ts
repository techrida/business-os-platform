import { expect, type Page } from '@playwright/test';

import { idFromUrl } from '../../helpers/fixture-flow';
import { chooseOption, selectByLabel } from '../../helpers/select';

export async function receiveCables(page: Page, quantity: number): Promise<void> {
  await page.goto('/procurement/orders?q=PO-QA-S26-T');
  await page.getByRole('link', { name: 'PO-QA-S26-T', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Lines' })).toBeVisible();
  const purchaseOrderId = idFromUrl(page);
  const issue = page.getByRole('button', { name: 'Issue purchase order', exact: true });
  if (await issue.isVisible()) {
    await issue.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Issue purchase order', exact: true }).click();
    await expect(issue).toHaveCount(0, { timeout: 30_000 });
  }

  await page.goto(`/procurement/receipts/new?po=${encodeURIComponent(purchaseOrderId)}`);
  await page.waitForLoadState('networkidle');
  await chooseOption(selectByLabel(page, 'Warehouse'), { label: /MAIN/ });
  await chooseOption(selectByLabel(page, /Location \(line 1\)/), { label: /MAIN/ });
  await page.getByLabel('Quantity received (line 1)').fill(String(quantity));
  await page.getByRole('button', { name: 'Save draft receipt', exact: true }).click();
  await expect(page).toHaveURL(/\/procurement\/receipts\/[0-9a-f-]{36}\?created=1$/);
  await page.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
  await expect(
    page.getByRole('table', { name: 'Receipt lines' }).getByText('In stock', { exact: true }),
  ).toBeVisible();
}

export async function createAndReserveDelivery(
  page: Page,
  salesOrderNumber: string,
): Promise<string> {
  await page.goto(`/sales-orders?q=${encodeURIComponent(salesOrderNumber)}`);
  const orderLink = page.getByRole('link', { name: salesOrderNumber, exact: true }).first();
  await expect(orderLink).toBeVisible();
  await orderLink.click();
  const salesOrderId = idFromUrl(page);
  await page
    .getByRole('region', { name: 'Deliveries' })
    .getByRole('link', { name: 'Create delivery order' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'New delivery order' })).toBeVisible();
  await chooseOption(selectByLabel(page, 'Warehouse'), { label: /MAIN/ });
  await page.getByLabel('Quantity for line 1').fill('1');
  await page.getByRole('button', { name: 'Create delivery order', exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/deliveries\/[0-9a-f-]{36}\?created=1$/);
  const deliveryOrderId = idFromUrl(page);
  await chooseOption(page.getByRole('combobox', { name: 'Location' }), { label: /MAIN/ });
  await page.getByRole('button', { name: 'Reserve', exact: true }).click();
  await expect(page.getByText('Reserved', { exact: true })).toBeVisible();
  return deliveryOrderId;
}

export async function dispatchFromDialog(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Dispatch', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Dispatch', exact: true }).click();
}

export { idFromUrl };
