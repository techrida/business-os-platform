// A three-currency expense claim against the real stack (P7 unit H14, browser check E1). Finance (the founder) adds
// today's USD rate and a fresh category; the demo employee (Anita Break, who has an employee record) files a claim on a
// 390 px phone with an NPR, an INR and a company-paid USD line, each with a receipt photo, saves it and submits it.
import { expect, test, type Locator } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const shortSha = (process.env.GITHUB_SHA ?? process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);

const letters = (n: number) =>
  Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join(
    '',
  );

async function photograph(line: Locator, name: string) {
  await line.locator('input[type="file"][capture="environment"]').setInputFiles({
    name,
    mimeType: 'image/png',
    buffer: PNG,
  });
  await expect(line.getByText('Receipt added')).toBeVisible({ timeout: 60_000 });
}

test('a three-currency claim with receipts', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const app = baseURL ?? 'https://app.localhost';
  const category = `E2E Travel ${letters(6)}`;
  const purpose = `E2E claim ${letters(8)}`;
  const opened: Signed[] = [];
  try {
    const finance = await signInAs(browser, app, 'founder');
    opened.push(finance);

    await test.step('Finance adds today’s USD rate (a duplicate is fine)', async () => {
      const page = finance.page;
      await page.goto('/settings/currencies');
      // The form opens on USD and today's date.
      await page.getByLabel('Rate (NPR for 1 unit)').fill('132.45');
      await page.getByLabel('Source').fill('e2e');
      await page.getByRole('button', { name: 'Add rate' }).click();
      await expect(page.getByRole('button', { name: 'Add rate' })).toBeEnabled();
    });

    await test.step('Finance adds a category that needs receipts', async () => {
      const page = finance.page;
      await page.goto('/settings/people/expenses');
      await expect(page.getByRole('heading', { level: 1, name: 'Expenses' })).toBeVisible();
      await page.getByRole('button', { name: 'Add category' }).click();
      const dialog = page.getByRole('dialog', { name: 'New category' });
      await dialog.getByLabel('Name').fill(category);
      await chooseOption(selectByLabel(dialog, 'Expense account'), { index: 0 });
      await expect(dialog.getByRole('checkbox', { name: 'Receipt needed' })).toBeChecked();
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('row').filter({ hasText: category })).toBeVisible();
    });

    const employee = await signInAs(browser, app, 'employee');
    opened.push(employee);
    const page = employee.page;
    await page.setViewportSize({ width: 390, height: 844 });

    await test.step('the employee fills three lines with receipts and saves a draft', async () => {
      await page.goto('/expenses/claims/new');
      await expect(page.getByRole('heading', { level: 1, name: 'New expense' })).toBeVisible();
      await page.getByLabel('Purpose').fill(purpose);
      await expect(selectByLabel(page, 'Cost centre')).toContainText('General');

      const line1 = page.getByRole('group', { name: 'Line 1' });
      await chooseOption(selectByLabel(line1, 'Category'), { label: category });
      await line1.getByLabel('Amount').fill('1000');
      await photograph(line1, 'r1.png');

      await page.getByRole('button', { name: 'Add line' }).click();
      const line2 = page.getByRole('group', { name: 'Line 2' });
      await chooseOption(selectByLabel(line2, 'Category'), { label: category });
      await chooseOption(selectByLabel(line2, 'Currency'), 'INR');
      await line2.getByLabel('Amount').fill('500');
      await photograph(line2, 'r2.png');

      await page.getByRole('button', { name: 'Add line' }).click();
      const line3 = page.getByRole('group', { name: 'Line 3' });
      await chooseOption(selectByLabel(line3, 'Category'), { label: category });
      await chooseOption(selectByLabel(line3, 'Currency'), 'USD');
      await chooseOption(selectByLabel(line3, 'Paid by'), { label: 'Company paid' });
      await line3.getByLabel('Amount').fill('10');
      await photograph(line3, 'r3.png');

      await page.getByRole('button', { name: 'Save draft' }).click();
      await expect(page.getByText('Draft saved.')).toBeVisible();
      await expect(page).toHaveURL(/\/expenses\/claims\/[0-9a-f-]{36}$/);
      await expect(line3.getByText(/at the saved rate/)).toBeVisible();
      await expect(page.getByText('Total (NPR)')).toBeVisible();
      await fits(page);
    });

    await test.step('the employee submits the claim', async () => {
      // After the first save the page may re-render as the saved claim, whose button reads "Submit".
      await page.getByRole('button', { name: /^Submit( claim)?$/ }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: /^Expense claim EXP-/ }),
      ).toBeVisible();
      await expect(page.getByText('Submitted', { exact: true }).first()).toBeVisible();
      await fits(page);
      await captureBoth(page, `h14-expense-claim-${shortSha}`);
    });
  } finally {
    await Promise.all(opened.map((s) => s.context.close()));
  }
});
