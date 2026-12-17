import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';
import { ensureTrialBooks } from './books-helpers';

test('Finance starts the trial and reads the tie-outs', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const { page } = finance;
    await ensureTrialBooks(page);
    await expect(page.getByRole('heading', { name: /Last run: generation/ })).toBeVisible({
      timeout: 120_000,
    });
    await expect(
      page
        .getByRole('table', { name: 'Tie-outs' })
        .getByRole('row')
        .filter({ hasText: /^T1 Coverage/ }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await finance.context.close();
  }
});

test('Finance ignores a posting exception with a reason', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const base = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, base, 'finance');
  try {
    const { page } = finance;
    await ensureTrialBooks(page);
    await page.goto('/accounting/exceptions?status=open');
    const table = page.getByRole('table', { name: 'Posting exceptions' });
    await expect(table).toBeVisible();

    const ignoreButtons = table.getByRole('button', { name: 'Ignore', exact: true });
    if ((await ignoreButtons.count()) === 0) {
      // Create one unlinked bank account and confirm a small bank charge so the posting worker
      // raises a genuine LINK_MISSING exception without touching any existing QA records.
      const suffix = randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase();
      const bankName = `E2E Exc Bank ${suffix}`;
      await page.goto('/settings/company-accounts');
      const bankForm = page.getByRole('form', { name: 'Add a bank account' });
      await bankForm.getByLabel('Name', { exact: true }).fill(bankName);
      await bankForm.getByLabel('Bank name', { exact: true }).fill('E2E Exc Bank');
      await bankForm.getByLabel('Last four characters of the account number').fill('8841');
      await bankForm.getByRole('button', { name: 'Add bank account', exact: true }).click();
      await expect(page.getByText(`Added ${bankName}.`)).toBeVisible();

      const accountant = await signInAs(browser, base, 'accountant');
      try {
        await accountant.page.goto('/accounting/bank');
        await accountant.page.getByRole('button', { name: 'New bank entry', exact: true }).click();
        const entry = accountant.page.getByRole('dialog', { name: 'New bank entry' });
        await chooseOption(selectByLabel(entry, 'Kind'), 'bank_charge');
        await chooseOption(selectByLabel(entry, 'From account'), { label: bankName });
        await entry.getByLabel('Amount', { exact: true }).fill('10.00');
        await entry.getByRole('button', { name: 'Record entry', exact: true }).click();
        await expect(
          entry.getByText('The entry was recorded. A second person must confirm it.'),
        ).toBeVisible();
        await entry.getByRole('button', { name: 'Done', exact: true }).click();
      } finally {
        await accountant.context.close();
      }

      await page.goto('/accounting/bank');
      const pending = page
        .getByRole('table', { name: 'Bank entries waiting for confirmation' })
        .getByRole('row')
        .filter({ hasText: bankName });
      await pending.getByRole('button', { name: 'Confirm', exact: true }).click();
      const confirm = page.getByRole('dialog', { name: 'Confirm' });
      await confirm.getByRole('button', { name: 'Confirm entry', exact: true }).click();
      await expect(
        page
          .getByRole('table', { name: 'Recent bank entries' })
          .getByRole('row')
          .filter({ hasText: bankName })
          .getByText(/^BE-/),
      ).toBeVisible();

      await expect(async () => {
        await page.goto('/accounting/exceptions?status=open');
        await expect(
          table.getByRole('button', { name: 'Ignore', exact: true }).first(),
        ).toBeVisible({ timeout: 3_000 });
      }).toPass({ timeout: 60_000 });
    }

    const row = table
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: 'Ignore', exact: true }) })
      .first();
    await expect(row).toBeVisible();
    const document = (await row.locator('td').nth(1).innerText()).trim();
    const matchingRows = table.getByRole('row').filter({ hasText: document });
    const beforeCount = await matchingRows.count();
    await row.getByRole('button', { name: 'Ignore', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Reason', { exact: true }).fill('Reviewed during the books rebuild.');
    await dialog.getByRole('button', { name: 'Ignore', exact: true }).click();
    await expect(matchingRows).toHaveCount(beforeCount - 1);
    await page.getByRole('link', { name: 'Ignored', exact: true }).click();
    await expect(
      page
        .getByRole('table', { name: 'Posting exceptions' })
        .getByRole('row')
        .filter({ hasText: document }),
    ).toBeVisible();
  } finally {
    await finance.context.close();
  }
});
