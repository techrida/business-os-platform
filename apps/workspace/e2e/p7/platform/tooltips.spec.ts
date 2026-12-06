import { expect, test, type BrowserContext } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture } from '../../helpers/p5-project';

/**
 * X-C15: a field's info button has no hover on a touch screen, so a tap opens its text and a tap elsewhere closes
 * it. `signInAs` takes no context options, so the signed-in cookies are copied into a touch context at phone width.
 */
test('a phone user taps the info button of a field and reads its text', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const opened: BrowserContext[] = [];

  try {
    const page = await test.step('sign in as the accountant in a touch context', async () => {
      const { context } = await signInAs(browser, appBase, 'accountant');
      opened.push(context);
      const touch = await browser.newContext({
        baseURL: appBase,
        hasTouch: true,
        viewport: { width: 390, height: 844 },
        storageState: await context.storageState(),
      });
      opened.push(touch);
      return touch.newPage();
    });

    await test.step('open the new payment page', async () => {
      await page.goto('/payments/new');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    });

    await test.step('open the tax withheld section', async () => {
      await page.getByText('The customer withheld tax at source (TDS)').click();
    });

    await test.step('tap the info button and read its text', async () => {
      await page.getByRole('button', { name: 'About Tax withheld' }).tap();
      await expect(page.locator('[data-side]')).toContainText(
        'The amount the customer withheld and did not send.',
      );
      await capture(page, 'x-c15-field-help-touch');
    });

    await test.step('a tap elsewhere closes it', async () => {
      await page.getByRole('heading', { level: 1 }).tap();
      await expect(page.locator('[data-side]')).toHaveCount(0);
    });
  } finally {
    for (const context of opened) await context.close();
  }
});
