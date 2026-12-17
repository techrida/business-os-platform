import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { fillDateField } from '../../helpers/date-fields';
import { signInAs, type Signed } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { chooseOption, selectByName } from '../../helpers/select';

const evidenceDir = process.env.BOS_E2E_P5_EVIDENCE_DIR;

async function captureWidths(page: Page, name: string) {
  if (!evidenceDir) return;
  const original = page.viewportSize();
  mkdirSync(evidenceDir, { recursive: true });
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: join(evidenceDir, `${name}-${width}.png`), fullPage: true });
    }
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

async function openHistory(page: Page) {
  await page.goto('/procurement/requests/new');
  await fillDateField(page, 'Needed by', '2030-12-01');
  await chooseOption(selectByName(page, 'departmentId'), { index: 0 });
  await chooseOption(selectByName(page, 'costCenterId'), { index: 0 });
  await page.getByLabel('Budget code').fill('S11-E2E');
  await page.getByLabel('Why is this needed?').fill(`S11 procurement history ${Date.now()}`);
  await page.getByLabel('Description').fill('Replacement pump');
  await page.getByLabel('Unit', { exact: true }).fill('pcs');
  await page.getByLabel('Quantity', { exact: true }).first().fill('1');
  await page
    .getByLabel(/Estimated unit price/)
    .first()
    .fill('25000.00');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/procurement\/requests\/[0-9a-f-]{36}\?created=1/);
  const requestUrl = page.url();

  await page.getByRole('button', { name: 'Submit for approval' }).click();
  const dialog = page.getByRole('dialog', { name: 'Submit for approval?' });
  await dialog.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page.getByText('Awaiting approval', { exact: true })).toBeVisible();
  return new URL(requestUrl).pathname;
}

test('procurement records show their history, comments and row actions', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];
  try {
    const founder = await signInAs(browser, appBase, 'founder');
    opened.push(founder);
    const { page } = founder;

    const requestPath = await openHistory(page);
    const history = page.getByRole('region', { name: 'History', exact: true });
    await expect(history.getByText('Sent for approval', { exact: true })).toBeVisible();
    await expect(history.getByText('Request created', { exact: true })).toBeVisible();
    await expect(history.locator('time')).toHaveCount(2);
    await expect(history.getByText('Dev Founder', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Comments', exact: true })).toBeVisible();
    await captureWidths(page, 's11-request-history');

    await page.goto('/procurement/requests');
    const row = page.locator('tr').filter({ has: page.locator(`a[href="${requestPath}"]`) });
    await row.getByRole('button', { name: /Actions for/ }).click();
    await expect(page.getByRole('link', { name: 'View' })).toHaveAttribute('href', requestPath);
    await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);

    await page.goto('/vendors');
    const vendorLink = page.locator('tbody a[href^="/vendors/"]').first();
    await expect(vendorLink).toBeVisible();
    await vendorLink.click();
    await expect(page.getByRole('region', { name: 'History', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Changes', exact: true })).toBeVisible();
    await captureWidths(page, 's11-vendor-history');

    await page.goto(requestPath);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('region', { name: 'History', exact: true })).toBeVisible();
    await fits(page);
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
