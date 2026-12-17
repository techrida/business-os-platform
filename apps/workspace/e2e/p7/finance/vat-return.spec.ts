import { bsPeriodsOf } from '@bos/locale';
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { minimalPdf } from '../../helpers/pdf-fixture';

test('an accountant prepares the VAT return and finance records the payment', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
  let detailPath = '';
  const accountant = await signInAs(browser, app, 'accountant');
  try {
    const { page } = accountant;
    await page.goto('/tax/vat');
    await expect(page.getByRole('heading', { level: 1, name: 'VAT return' })).toBeVisible();
    const activeYear = page.locator('nav[aria-label="Fiscal year"] [aria-current="page"]');
    let yearLabel = activeYear.first();
    if ((await yearLabel.count()) === 0) {
      const anyYear = page.locator('nav[aria-label="Fiscal year"] a').first();
      if ((await anyYear.count()) > 0) yearLabel = anyYear;
    }
    const label = (await yearLabel.textContent())?.trim() ?? '';
    if (label === '') {
      throw new Error('No fiscal year in the seed: create one before running this spec (X-P06).');
    }
    const period = bsPeriodsOf(label).find((p) => p.start <= today && today <= p.end);
    if (period === undefined) {
      throw new Error(`No fiscal period covers today in ${label}.`);
    }
    await page
      .getByRole('table', { name: 'VAT returns' })
      .getByRole('link', { name: period.name, exact: true })
      .click();
    await expect(page).toHaveURL(/\/tax\/vat\/[0-9a-f-]{36}/);
    detailPath = new URL(page.url()).pathname;

    const start = page.getByRole('button', { name: 'Start return', exact: true });
    const prepare = page.getByRole('button', { name: 'Prepare', exact: true });
    const figures = page.getByText('Output VAT', { exact: true }).first();
    await expect
      .poll(
        async () =>
          (await start.isVisible()) || (await prepare.isVisible()) || (await figures.isVisible()),
      )
      .toBe(true);
    if (await start.isVisible()) {
      await start.click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Start', exact: true }).click();
      // CommandDialog("Start return") unmounts on revalidatePath once the return row exists.
      await expect(dialog).toBeHidden();
      await expect(prepare).toBeVisible();
    }
    if (await prepare.isVisible()) {
      await prepare.click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Prepare', exact: true }).click();
      await expect(dialog.getByText('The figures were computed.')).toBeVisible();
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    }
    await page.goto(detailPath);
    await expect(page.getByRole('heading', { level: 1, name: 'VAT return' })).toBeVisible();
    for (const label of ['Output VAT', 'Input VAT', 'Adjustments', 'Amount payable'])
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    await expect(
      page.getByText('Filing is switched off until the VAT month rule is confirmed.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record filing', exact: true })).toHaveCount(0);
    const status = await page.locator('body').textContent();
    expect(status).toContain('Prepared');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await accountant.context.close();
  }

  const finance = await signInAs(browser, app, 'finance');
  try {
    const { page } = finance;
    await page.goto(detailPath);
    await page.getByRole('button', { name: 'Record payment', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const vat = dialog.locator('input[name="amount.vat"]');
    const vatValue = (await vat.inputValue()).trim();
    const amount = Number(vatValue);
    if (Number.isFinite(amount) && amount > 0) {
      await dialog.locator('input[type="file"]').setInputFiles({
        name: 'payment-proof.pdf',
        mimeType: 'application/pdf',
        buffer: minimalPdf('VAT payment proof'),
      });
      await expect(dialog.getByText('payment-proof.pdf')).toBeVisible({ timeout: 60_000 });
      await dialog.getByRole('button', { name: 'Record payment', exact: true }).click();
      await expect(dialog.getByText('The payment was recorded.')).toBeVisible();
    } else {
      await vat.fill('');
      await dialog.locator('input[type="file"]').setInputFiles({
        name: 'payment-proof.pdf',
        mimeType: 'application/pdf',
        buffer: minimalPdf('VAT payment proof'),
      });
      await expect(dialog.getByText('payment-proof.pdf')).toBeVisible({ timeout: 60_000 });
      await dialog.getByRole('button', { name: 'Record payment', exact: true }).click();
      await expect(dialog.getByText('Enter an amount for VAT or TDS.').first()).toBeVisible();
    }
  } finally {
    await finance.context.close();
  }
});
