// C24: Finance puts an issued invoice on hold as a dispute and resolves it, on the invoice page. The spec changes
// shared fixture data, so it resolves what it opened, and first resolves a hold a failed earlier run left open.
import { execFileSync } from 'node:child_process';

import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const holdCard = (page: Page) =>
  page
    .getByRole('main')
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Hold', exact: true }) })
    .first();

const shortSha = () => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'local';
  }
};

async function resolveHold(page: Page, resolution: string) {
  await holdCard(page).getByRole('button', { name: 'Resolve', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Resolve the hold' });
  await dialog.getByLabel('Resolution').fill(resolution);
  await dialog.getByRole('button', { name: 'Resolve', exact: true }).click();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(holdCard(page).getByText('This invoice is not on hold.')).toBeVisible();
}

test('Finance puts an issued invoice on hold and resolves it', async ({ browser, baseURL }) => {
  expect(
    process.env.BOS_E2E_INVOICE_ISSUED ?? '',
    'BOS_E2E_INVOICE_ISSUED is set by .github/qa/export-ids.sh',
  ).not.toBe('');
  test.setTimeout(120_000);
  const id = process.env.BOS_E2E_INVOICE_ISSUED!;
  const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  const { page } = signed;
  try {
    await page.goto(`/invoices/${id}`);
    const card = holdCard(page);
    await expect(card).toBeVisible();
    if (await card.getByRole('button', { name: 'Resolve', exact: true }).isVisible()) {
      await resolveHold(page, 'Left over from an earlier run');
    }

    await card.getByRole('button', { name: 'Put on hold', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Put this invoice on hold' });
    await dialog.getByRole('radio', { name: 'Dispute', exact: true }).click();
    await dialog.getByLabel('Reason').fill('Customer disputes the quantity');
    await dialog.getByRole('button', { name: 'Put on hold', exact: true }).click();
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(card.getByText('Dispute', { exact: true })).toBeVisible();
    await expect(card.getByText('Customer disputes the quantity')).toBeVisible();
    await captureBoth(page, `c24-hold-open-${shortSha()}`);

    await resolveHold(page, 'Agreed after call');
    await expect(card.getByText('Earlier holds', { exact: true }).first()).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await signed.context.close();
  }
});
