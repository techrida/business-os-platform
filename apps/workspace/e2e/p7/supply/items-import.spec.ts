// E1: an accountant previews and imports items, then opens an opening-stock draft (unit S38).
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { chooseDefaultWarehouse, optionLabels, selectByLabel } from '../../helpers/select';

function suffix(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

test('an accountant imports items and opening stock from files', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const app = baseURL ?? 'https://app.localhost';
  const tag = suffix();
  const itemA = `I${tag}A`;
  const itemB = `I${tag}B`;
  const rows = [
    'code,name,item_type,tracking,unit,category_code,hs_code,brand,model,warranty_months,sale_price,sale_currency,standard_cost',
    `${itemA},Import item A ${tag},stock,none,pcs,QA-S26,,,,,,,`,
    `${itemB},Import item B ${tag},stock,none,pcs,QA-S26,,,,,,,`,
    `I${tag}X,Invalid item ${tag},goods,none,pcs,QA-S26,,,,,,,`,
  ].join('\n');
  const accountant = await signInAs(browser, app, 'accountant');
  const { page } = accountant;

  try {
    await page.goto('/inventory/items');
    await page.getByRole('link', { name: 'Import items', exact: true }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Import items and opening stock' }),
    ).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: 'Import kind' }).getByRole('link', { name: 'Items' }),
    ).toHaveAttribute('aria-current', 'page');

    const itemsCsv = page
      .getByRole('group', { name: 'CSV file upload' })
      .locator('input[type="file"]');
    await itemsCsv.setInputFiles({
      name: `items-${tag}.csv`,
      mimeType: 'text/csv',
      buffer: Buffer.from(rows),
    });
    await expect(page).toHaveURL(/\/inventory\/items\/import\?kind=items&batch=/);
    await expect(page.getByText('Ready to import', { exact: true })).toHaveCount(2);
    await expect(page.getByText('Needs fixing', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Import 2 rows', exact: true }).click();
    await expect(page.getByRole('heading', { name: '2 created' })).toBeVisible();

    await itemsCsv.setInputFiles({
      name: `items-${tag}.csv`,
      mimeType: 'text/csv',
      buffer: Buffer.from(rows),
    });
    await expect(page).toHaveURL(/\/inventory\/items\/import\?kind=items&batch=/);
    await expect(page.getByText('Already exists', { exact: true })).toHaveCount(2);

    await page
      .getByRole('navigation', { name: 'Import kind' })
      .getByRole('link', { name: 'Opening stock' })
      .click();
    await expect(page).toHaveURL(/\/inventory\/items\/import\?kind=opening_stock/);
    const warehouse = selectByLabel(page, 'Warehouse');
    const warehouses = await optionLabels(warehouse);
    expect(
      warehouses.some((label) => /\(default\)$/.test(label)),
      'The QA seed must include an active default warehouse',
    ).toBe(true);
    const defaultWarehouse = await page.evaluate(async () => {
      const response = await fetch('/inventory/warehouse-options', { cache: 'no-store' });
      return (await response.json()) as {
        warehouses: { isDefault: boolean; locations: { code: string; kind: string }[] }[];
      };
    });
    const defaultStorageLocation = defaultWarehouse.warehouses
      .find((candidate) => candidate.isDefault)
      ?.locations.find((location) => location.kind === 'storage');
    expect(
      defaultStorageLocation,
      'The default warehouse must offer a storage location',
    ).toBeDefined();
    await chooseDefaultWarehouse(warehouse);
    const openingCsv = page
      .getByRole('group', { name: 'CSV file upload' })
      .locator('input[type="file"]');
    await openingCsv.setInputFiles({
      name: `opening-${tag}.csv`,
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'item_code,location_code,batch_no,expiry_on,serial_no,quantity,unit_value_npr,opening_case',
          `${itemA},${defaultStorageLocation!.code},,,,3,10.00,`,
        ].join('\n'),
      ),
    });
    await expect(page).toHaveURL(/\/inventory\/items\/import\?kind=opening_stock&batch=/);
    await expect(page.getByText('Ready to import', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Import 1 rows', exact: true }).click();
    await expect(page.getByRole('heading', { name: '1 created' })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.getByRole('link', { name: 'Open the adjustment' }).click();
    await expect(page).toHaveURL(/\/inventory\/adjustments\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Opening balance', { exact: true }).first()).toBeVisible();
  } finally {
    await accountant.context.close();
  }
});
