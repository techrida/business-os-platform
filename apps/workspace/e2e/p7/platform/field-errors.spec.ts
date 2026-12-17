import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test('a refused CSV upload is explained under the file field', async ({ browser, baseURL }) => {
  const { context, page } = await signInAs(browser, baseURL!, 'sales');
  try {
    await test.step('open the customer CSV import form', async () => {
      await page.goto('/imports/customers');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Check the file' })).toBeVisible();
    });
    await test.step('submit without a file and read the error beneath the file field', async () => {
      await page.getByRole('button', { name: 'Check the file' }).click();
      await expect(page).toHaveURL(/\/imports\/customers\?error=/);
      const file = page.locator('input[type="file"][name="file"]');
      await expect(page.getByText('Choose a CSV file to upload.')).toBeVisible();
      await expect(page.getByText('The file was not accepted')).toHaveCount(0);
      await expect(file).toHaveAttribute('aria-invalid', 'true');
      const messageId = await file.getAttribute('aria-describedby');
      expect(messageId).toBeTruthy();
      await expect(page.locator(`[id="${messageId}"]`)).toHaveText('Choose a CSV file to upload.');
      await expect(page.getByRole('button', { name: 'About CSV file' })).toBeVisible();
    });
    await test.step('capture the error at desktop and phone widths', async () => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await fits(page);
      await capture(page, 'x-c37-import-refused');
      await page.setViewportSize({ width: 390, height: 844 });
      await fits(page);
      await capture(page, 'x-c37-import-refused');
    });
  } finally {
    await context.close();
  }
});
