// Settings > Warehouses against the real stack (unit S21): the founder adds a warehouse, finds its three default
// locations and adds a storage location; the warehouse persona (no inventory.warehouse.manage) cannot open the
// screen. The QA entity is made after migration and may have no warehouse, so the spec makes its own and never
// retires or re-defaults one.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const PATH = '/settings/inventory/warehouses';

/** `W` plus six random upper-case letters or digits: a fresh code each run (there is no delete route). */
function freshCode(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = 'W';
  for (let i = 0; i < 6; i += 1) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  return code;
}

test('the founder adds a warehouse and finds its three locations', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const code = freshCode();
  const founder = await signInAs(browser, app, 'founder');
  const { page } = founder;
  try {
    await test.step('add a warehouse from the list page', async () => {
      await page.goto(PATH);
      await expect(page.getByRole('heading', { level: 1, name: 'Warehouses' })).toBeVisible();
      await page.getByRole('button', { name: 'Add warehouse' }).click();
      await page.getByLabel('Code', { exact: true }).fill(code);
      await page.getByLabel('Name', { exact: true }).fill('E2E store');
      await page.getByRole('button', { name: 'Save warehouse' }).click();
      await expect(page.getByRole('link', { name: code, exact: true })).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await page.setViewportSize({ width: 1280, height: 844 });
      await captureBoth(page, 's21-warehouses');
    });

    await test.step('open it and find MAIN, QUARANTINE and TRANSIT', async () => {
      await page.getByRole('link', { name: code, exact: true }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: `${code} E2E store` }),
      ).toBeVisible();
      const table = page.getByRole('table', { name: 'Locations of this warehouse' });
      for (const [location, kind] of [
        ['MAIN', 'Storage'],
        ['QUARANTINE', 'Quarantine'],
        ['TRANSIT', 'In transit'],
      ] as const) {
        const row = table
          .getByRole('row')
          .filter({ has: page.getByRole('rowheader', { name: location, exact: true }) });
        // The cells after the code row header are Name, Kind, Status: QUARANTINE's name and kind both read Quarantine.
        await expect(row.getByRole('cell').nth(1)).toHaveText(kind);
      }
    });

    await test.step('add a storage location', async () => {
      await page.getByRole('button', { name: 'Add location' }).click();
      await page.getByLabel('Code', { exact: true }).fill('SHELF1');
      await page.getByLabel('Name', { exact: true }).fill('Shelf 1');
      await page.getByRole('button', { name: 'Save location' }).click();
      const table = page.getByRole('table', { name: 'Locations of this warehouse' });
      const row = table
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: 'SHELF1', exact: true }) });
      await expect(row.getByRole('cell', { name: 'Storage', exact: true })).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await page.setViewportSize({ width: 1280, height: 844 });
      await captureBoth(page, 's21-warehouse-detail');
    });
  } finally {
    await founder.context.close();
  }
});

test('a person without the grant cannot open warehouse settings', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const warehouse = await signInAs(browser, app, 'warehouse');
  const { page } = warehouse;
  try {
    await page.goto(PATH);
    await expect(page).not.toHaveURL(/\/settings\/inventory\/warehouses/);
  } finally {
    await warehouse.context.close();
  }
});
