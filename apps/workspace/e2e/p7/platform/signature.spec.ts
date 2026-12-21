import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

test('an admin uploads and removes the signature on Document templates', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, app, 'founder');

  try {
    await page.goto('/settings/documents');
    await expect(page.getByRole('heading', { level: 1, name: 'Document templates' })).toBeVisible();

    const card = page.getByRole('group', { name: 'Signature' });
    const remove = card.getByRole('button', { name: 'Remove the signature picture' });
    const removeSignature = async () => {
      await remove.click();
      await page.getByRole('dialog').getByRole('button', { name: 'Remove picture' }).click();
      await expect(card).toContainText('Upload picture');
      await expect(card).toContainText('No signature');
    };

    if (await remove.isVisible()) await removeSignature();

    await card.getByRole('button', { name: 'Upload picture' }).click();
    await page.getByLabel('Choose picture file').setInputFiles({
      name: 'signature.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
    await expect(card.getByRole('button', { name: 'View the signature picture' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(card).toContainText('Replace picture');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);

    await removeSignature();
  } finally {
    await context.close();
  }
});
