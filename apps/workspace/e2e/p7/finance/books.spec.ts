import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

test('Finance starts the trial and reads the tie-outs', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const { page } = finance;
    await page.goto('/accounting/books');
    await expect(page.getByRole('heading', { level: 1, name: 'Books' })).toBeVisible();
    const setup = page.getByText('Setup', { exact: true });
    if (await setup.isVisible()) {
      await page.getByRole('button', { name: 'Start trial', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Start trial', exact: true })
        .click();
    }
    await expect(page.getByText('Trial', { exact: true })).toBeVisible({ timeout: 120_000 });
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
  test.setTimeout(120_000);
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  try {
    const { page } = finance;
    await page.goto('/accounting/exceptions?status=open');
    await expect(page.getByRole('heading', { level: 1, name: 'Posting exceptions' })).toBeVisible();
    const table = page.getByRole('table', { name: 'Posting exceptions' });
    const row = table.getByRole('row').nth(1);
    await expect(row).toBeVisible();
    const document = await row.locator('td').nth(1).innerText();
    await row.getByRole('button', { name: 'Ignore', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Reason', { exact: true }).fill('Reviewed during the books rebuild.');
    await dialog.getByRole('button', { name: 'Ignore', exact: true }).click();
    await expect(table.getByRole('row').filter({ hasText: document })).toHaveCount(0);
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
