// Settings > Organisation > Messages to customers and vendors against the real stack: a founder turns an outbound
// switch on, reloads, and turns it back; an accountant (settings.finance.write, no admin.settings.write) cannot open
// the page. Only `Statement in the customer portal` is flipped: no unit reads it yet, so a run sends nothing.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test('the Founder turns an outbound switch on and back', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  const { page } = founder;
  const heading = page.getByRole('heading', {
    level: 1,
    name: 'Messages to customers and vendors',
  });
  const box = page.getByRole('checkbox', { name: 'Statement in the customer portal' });
  let before: string | null = null;
  const opposite = () => (before === 'true' ? 'false' : 'true');

  try {
    await test.step('open the page from the Settings menu', async () => {
      await page.goto('/settings');
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      await page
        .getByRole('link', { name: 'Messages to customers and vendors', exact: true })
        .first()
        .click();
      await expect(page).toHaveURL(/\/settings\/outbound-messages$/);
      await expect(heading).toBeVisible();
    });

    await test.step('turn the switch the other way and save', async () => {
      // Test stacks may start with it on: the demo seed turns switches on.
      before = await box.getAttribute('aria-checked');
      await box.click();
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByText('Changes saved.')).toBeVisible();
      await page.reload();
      await expect(box).toHaveAttribute('aria-checked', opposite());
    });

    await test.step('fits at 1280 and 390 px', async () => {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(heading).toBeVisible();
        await capture(page, 'x-u09-outbound-messages');
        await fits(page);
      }
    });

    await test.step('put it back and save', async () => {
      await box.click();
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByText('Changes saved.')).toBeVisible();
      await page.reload();
      await expect(box).toHaveAttribute('aria-checked', before ?? 'false');
    });
  } finally {
    await founder.context.close();
  }
});

test('an accountant cannot open the outbound messages page', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const accountant = await signInAs(browser, app, 'accountant');
  const { page } = accountant;
  try {
    await page.goto('/settings/outbound-messages');
    await expect(page).not.toHaveURL(/\/settings\/outbound-messages$/);
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Messages to customers and vendors', exact: true }),
    ).toHaveCount(0);
  } finally {
    await accountant.context.close();
  }
});
