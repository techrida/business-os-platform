// E1: a dispatched order's goods come back into quarantine and are restocked (unit S34).
import { expect, test, type Page } from '@playwright/test';

import { minimalPdf } from '../../helpers/pdf-fixture';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function suffix(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

async function approveFromInbox(page: Page, number: string): Promise<void> {
  await page.goto(`/inbox?q=${encodeURIComponent(number)}`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByText(number, { exact: false }).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByText(number, { exact: false }).first().click();
  await page.waitForURL(/\/inbox\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve request' });
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.waitForURL(/\/inbox\?decided=approve/, { timeout: 30_000 });
}

test("a dispatched order's goods come back into quarantine and are restocked", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const app = baseURL ?? 'https://app.localhost';
  const tag = suffix();
  const warehouseCode = `E2E-${tag}`;
  const locationCode = `STORE${tag.slice(0, 3)}`;
  const itemCode = 'QA-S26-CABLE';
  const filename = `return-${tag}.pdf`;
  const opened: Signed[] = [];

  try {
    const founder = await signInAs(browser, app, 'founder');
    opened.push(founder);
    await test.step('the founder creates a warehouse with one storage location', async () => {
      const page = founder.page;
      await page.goto('/settings/inventory/warehouses');
      await page.getByRole('button', { name: 'Add warehouse', exact: true }).click();
      const warehouse = page.getByRole('dialog');
      await warehouse.getByLabel('Code', { exact: true }).fill(warehouseCode);
      await warehouse.getByLabel('Name', { exact: true }).fill('E2E return store');
      await warehouse.getByRole('button', { name: 'Save warehouse', exact: true }).click();
      await expect(page.getByRole('link', { name: warehouseCode, exact: true })).toBeVisible();
      await page.getByRole('link', { name: warehouseCode, exact: true }).click();
      await page.getByRole('button', { name: 'Add location', exact: true }).click();
      const location = page.getByRole('dialog');
      await location.getByLabel('Code', { exact: true }).fill(locationCode);
      await location.getByLabel('Name', { exact: true }).fill('Shelf 1');
      await location.getByRole('button', { name: 'Save location', exact: true }).click();
      await expect(
        page
          .getByRole('table', { name: 'Locations of this warehouse' })
          .getByRole('row')
          .filter({ hasText: locationCode }),
      ).toBeVisible();
    });

    const accountant = await signInAs(browser, app, 'accountant');
    opened.push(accountant);
    let adjustmentNumber = '';
    await test.step('the accountant records an approved opening balance of 3 at 10.00', async () => {
      const page = accountant.page;
      await page.goto('/inventory/adjustments/new');
      await expect(page.getByRole('heading', { level: 1, name: 'New adjustment' })).toBeVisible();
      await chooseOption(selectByLabel(page, 'Reason'), { label: 'Opening balance' });
      await chooseOption(selectByLabel(page, 'Warehouse'), {
        label: new RegExp(escapeRegExp(warehouseCode)),
      });
      await page.getByRole('combobox', { name: /^Item/ }).fill(itemCode);
      await page.getByRole('option', { name: new RegExp(`^${escapeRegExp(itemCode)}`) }).click();
      await chooseOption(selectByLabel(page, 'Opening case'), {
        label: 'Not billed yet, in stock',
      });
      await chooseOption(selectByLabel(page, 'Location'), {
        label: new RegExp(escapeRegExp(locationCode)),
      });
      await page.getByLabel('Quantity change').fill('3');
      await page.getByLabel('Unit value').fill('10.00');
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await page.waitForURL(/\/inventory\/adjustments\/[0-9a-f-]{36}$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Draft adjustment' })).toBeVisible();

      await page.getByLabel('File to attach').setInputFiles({
        name: filename,
        mimeType: 'application/pdf',
        buffer: minimalPdf('S34 return opening balance'),
      });
      const files = page.getByRole('list', { name: 'Files of the adjustment' });
      await expect(files.getByText(filename)).toBeVisible({ timeout: 30_000 });
      await expect(async () => {
        await page.reload();
        await expect(files.getByText('Checks passed')).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 90_000 });

      await page.getByRole('button', { name: 'Submit for approval', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Adjustment ADJ/);
      adjustmentNumber = (await page.getByRole('heading', { level: 1 }).innerText())
        .trim()
        .replace(/^Adjustment\s+/, '');
      await expect(page.getByText('Waiting for approval', { exact: true }).first()).toBeVisible();
    });

    const finance = await signInAs(browser, app, 'finance');
    opened.push(finance);
    await test.step('Finance and Management approve the opening balance', async () => {
      await approveFromInbox(finance.page, adjustmentNumber);
      const management = await signInAs(browser, app, 'management');
      opened.push(management);
      await approveFromInbox(management.page, adjustmentNumber);
    });

    const pmo = await signInAs(browser, app, 'pmo');
    opened.push(pmo);
    let deliveryOrderUrl = '';
    await test.step('PMO plans and reserves 2 units on the confirmed order', async () => {
      const page = pmo.page;
      await page.goto('/sales-orders?q=SO-QA-S29-T');
      const orderLink = page.getByRole('link', { name: 'SO-QA-S29-T', exact: true }).first();
      await expect(orderLink).toBeVisible();
      await orderLink.click();
      await page
        .getByRole('region', { name: 'Deliveries' })
        .getByRole('link', { name: 'Create delivery order' })
        .click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'New delivery order' }),
      ).toBeVisible();
      await chooseOption(selectByLabel(page, 'Warehouse'), {
        label: new RegExp(escapeRegExp(warehouseCode)),
      });
      await page.getByLabel('Quantity for line 1').fill('2');
      await page.getByRole('button', { name: 'Create delivery order', exact: true }).click();
      await expect(page).toHaveURL(/\/inventory\/deliveries\/[0-9a-f-]{36}\?created=1$/);
      deliveryOrderUrl = page.url().split('?')[0]!;
      await chooseOption(page.getByRole('combobox', { name: 'Location' }), {
        label: new RegExp(escapeRegExp(locationCode)),
      });
      await page.getByRole('button', { name: 'Reserve', exact: true }).click();
      await expect(page.getByText('Reserved', { exact: true })).toBeVisible();
    });

    const warehouse = await signInAs(browser, app, 'warehouse');
    opened.push(warehouse);
    await test.step('the warehouse dispatches the order', async () => {
      const page = warehouse.page;
      await page.goto(deliveryOrderUrl);
      await page.getByRole('button', { name: 'Dispatch', exact: true }).first().click();
      await page.getByRole('dialog').getByRole('button', { name: 'Dispatch', exact: true }).click();
      await expect(page.getByText('Dispatched', { exact: true })).toBeVisible();
    });

    const sales = await signInAs(browser, app, 'sales');
    opened.push(sales);
    let returnUrl = '';
    await test.step('Sales opens a return from the delivery order and authorises it', async () => {
      const page = sales.page;
      await page.goto(deliveryOrderUrl);
      await page.getByRole('link', { name: 'Return', exact: true }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Return from customer' }),
      ).toBeVisible();
      await page.getByRole('spinbutton', { name: 'Quantity' }).fill('1');
      await page.getByLabel('Reason').fill('Damaged box');
      await page.getByRole('button', { name: 'Authorise', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Authorise this return?' });
      await dialog.getByRole('button', { name: 'Authorise', exact: true }).click();
      await expect(page).toHaveURL(/\/inventory\/returns\/[0-9a-f-]{36}$/);
      returnUrl = page.url();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Return RMA/);
    });

    await test.step('the warehouse receives the goods into quarantine', async () => {
      const page = warehouse.page;
      await page.goto(returnUrl);
      await page.getByRole('button', { name: 'Receive', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Receive the returned goods' });
      await dialog.getByRole('button', { name: 'Receive', exact: true }).click();
      await expect(page.getByText('Received', { exact: true }).first()).toBeVisible();
      await page.goto(`/inventory/stock?q=${encodeURIComponent(itemCode)}`);
      const row = page
        .getByRole('table', { name: 'Stock on hand' })
        .getByRole('row')
        .filter({ hasText: 'Quarantine' })
        .filter({ hasText: itemCode });
      await expect(row).toBeVisible();
      await expect(row).toContainText('1');
    });

    await test.step('the warehouse restocks the line and the return closes', async () => {
      const page = warehouse.page;
      await page.goto(returnUrl);
      await page.getByRole('button', { name: 'Decide', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: /^Decide:/ });
      await dialog.getByRole('radio', { name: 'Restock' }).click();
      await chooseOption(dialog.getByRole('combobox', { name: 'Restock into' }), {
        label: new RegExp(escapeRegExp(locationCode)),
      });
      await dialog.getByRole('button', { name: 'Save decision', exact: true }).click();
      await expect(page.getByText('Closed', { exact: true }).first()).toBeVisible();
    });

    await test.step('the return page fits a 390 px phone', async () => {
      const page = warehouse.page;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(returnUrl);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await fits(page);
    });
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
