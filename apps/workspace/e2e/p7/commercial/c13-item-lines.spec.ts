// C13: a service from the catalogue and a typed line share one priced quotation.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, optionLabels, selectByLabel } from '../../helpers/select';

const opportunityId = process.env['E2E_OPPORTUNITY_ID'] ?? '';
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function suffix(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

test('B1 sales quotes one catalogue item and one free-text line', async ({ browser, baseURL }) => {
  expect(opportunityId, 'E2E_OPPORTUNITY_ID is set by .github/qa/export-ids.sh').not.toBe('');
  test.setTimeout(180_000);
  const app = baseURL ?? 'https://app.localhost';
  const s = suffix();
  const code = `I${s}`;
  const name = `E2E service ${s}`;
  const finance = await signInAs(browser, app, 'finance');
  try {
    const { page } = finance;
    await page.goto('/inventory/items');
    await page.getByRole('link', { name: 'New item', exact: true }).click();
    await page.getByLabel('Code', { exact: true }).fill(code);
    await page.getByLabel('Name', { exact: true }).fill(name);
    await chooseOption(selectByLabel(page, 'Type'), { label: 'Service' });
    const unit = selectByLabel(page, 'Unit');
    const first = (await optionLabels(unit)).find((label) => label !== 'Choose a unit');
    expect(first, 'QA has a real sales unit').toBeDefined();
    await chooseOption(unit, { label: new RegExp(`^${escapeRegExp(first!)}$`) });
    await page.getByRole('button', { name: 'Save item', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: `${code} ${name}` })).toBeVisible();
    await page.getByRole('button', { name: 'Add price', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Price', { exact: true }).fill('1250.00');
    await dialog.getByRole('button', { name: 'Save price', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole('row').filter({ hasText: 'NPR' }).getByText('In force'),
    ).toBeVisible();
  } finally {
    await finance.context.close();
  }

  const sales = await signInAs(browser, app, 'sales');
  try {
    const { page } = sales;
    await page.goto(`/quotations/new?opportunityId=${encodeURIComponent(opportunityId)}&another=1`);
    await page.getByRole('radio', { name: 'Services', exact: true }).check();
    await page.getByRole('button', { name: 'Add line', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add line', exact: true });
    await dialog.getByRole('combobox', { name: /^Item/ }).fill(code);
    await page.getByRole('option', { name: new RegExp(`${code} ${escapeRegExp(name)}`) }).click();
    await expect(dialog.getByRole('combobox', { name: 'Title', exact: true })).toHaveValue(name);
    await expect(dialog.getByRole('textbox', { name: 'Rate (NPR)', exact: true })).toHaveValue(
      /^(1,250|1250)\.00$/,
    );
    await dialog.getByRole('spinbutton', { name: 'Quantity', exact: true }).fill('1');
    await chooseOption(selectByLabel(dialog, 'Tax code'), { index: 0 });
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await captureBoth(page, 'c13-item-line');
    await dialog.getByRole('button', { name: 'Add line', exact: true }).click();

    await page.getByRole('button', { name: 'Add line', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Title', exact: true }).fill('Site visit');
    await page.getByRole('option', { name: 'Add "Site visit"', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Unit', exact: true }).fill('job');
    await page.getByRole('option', { name: 'job', exact: true }).click();
    await dialog.getByRole('spinbutton', { name: 'Quantity', exact: true }).fill('1');
    await dialog.getByRole('textbox', { name: 'Rate (NPR)', exact: true }).fill('500');
    await chooseOption(selectByLabel(dialog, 'Tax code'), { index: 0 });
    await dialog.getByRole('button', { name: 'Add line', exact: true }).click();
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page).toHaveURL(/\/quotations\/[^/]+\/edit\?saved=1/);
    const lines = page.getByRole('table', { name: 'Quotation lines' });
    await expect(lines.getByText(name, { exact: true })).toBeVisible();
    await expect(lines.getByText('Site visit', { exact: true })).toBeVisible();
    const totals = page.getByRole('complementary', { name: 'Totals' });
    await expect(totals.getByText('Save the draft to see the totals.')).toHaveCount(0);
    await expect(totals).toContainText(/1,750\.00/);
  } finally {
    await sales.context.close();
  }
});
