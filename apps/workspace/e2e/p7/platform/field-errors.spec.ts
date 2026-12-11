import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture } from '../../helpers/p5-project';

/**
 * X-C37 AC-1/AC-7: a refused CSV upload is explained under the file field (with the box marked invalid), not in a
 * separate red alert above the panel.
 */
test('a refused CSV upload is explained under the file field', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, app, 'sales');
  try {
    await test.step('open the customers import page', async () => {
      await page.goto('/imports/customers');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    });

    await test.step('submit with no file chosen', async () => {
      await page.getByRole('button', { name: 'Check the file' }).click();
      await expect(page).toHaveURL(/\/imports\/customers\?error=/);
    });

    await test.step('the reason reads under the file field', async () => {
      await expect(page.getByText('Choose a CSV file to upload.')).toBeVisible();
      await expect(page.getByText('The file was not accepted')).toHaveCount(0);
      await expect(page.locator('input[type="file"][name="file"]')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    });

    await test.step('capture the field error at desktop and phone width', async () => {
      await capture(page, 'x-c37-import-refused');
      await page.setViewportSize({ width: 390, height: 844 });
      await capture(page, 'x-c37-import-refused');
    });
  } finally {
    await context.close();
  }
});
