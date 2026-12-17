import { expect, type Page } from '@playwright/test';

/** Starts the books when the current state offers that action, then verifies the trial state. */
export async function ensureTrialBooks(page: Page): Promise<void> {
  await page.goto('/accounting/books');
  await expect(page.getByRole('heading', { level: 1, name: 'Books' })).toBeVisible();

  const startTrial = page.getByRole('button', { name: 'Start trial', exact: true });
  if (await startTrial.isVisible().catch(() => false)) {
    await startTrial.click();
    const dialog = page.getByRole('dialog', { name: 'Start the trial' });
    await dialog.getByRole('button', { name: 'Start trial', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toBeVisible({
      timeout: 120_000,
    });
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  await expect(page.getByText('Trial', { exact: true })).toBeVisible({ timeout: 120_000 });
}
