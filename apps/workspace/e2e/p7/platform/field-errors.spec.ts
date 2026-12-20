import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test('a refused upload is explained on the master import screen', async ({ browser, baseURL }) => {
  const { context, page } = await signInAs(browser, baseURL!, 'sales');
  try {
    await test.step('the legacy customer import link opens the unified master import page', async () => {
      await page.goto('/imports/customers');
      await expect(page).toHaveURL(/\/imports$/);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Check the file' })).toBeVisible();
    });
    await test.step('submitting without a file explains the upload error', async () => {
      await page.getByRole('button', { name: 'Check the file' }).click();
      await expect(page).toHaveURL(/\/imports\?error=/);
      const alert = page.getByRole('alert').filter({ hasText: 'The file was not accepted' });
      await expect(alert).toBeVisible();
      await expect(page.getByText('Choose a .csv, .xlsx or .ods file to upload.')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Download the CSV template' })).toBeVisible();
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
