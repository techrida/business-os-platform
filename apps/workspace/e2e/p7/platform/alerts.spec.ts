// Settings > Alerts (X-G05): a Founder saves a webhook, sends a test alert and removes it again; anyone without
// admin.alerts.write is kept out. The webhook is an IP literal in a documentation range: the outbound guard accepts
// it without DNS and nothing answers there, so the test alert fails with "Discord could not be reached".
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

const WEBHOOK = 'https://192.0.2.10/api/webhooks/1/qa-token';

test('a founder saves a webhook, presses Send test alert, and removes the webhook', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const { page, context } = await signInAs(browser, app, 'founder');
  try {
    await test.step('open Alerts from Settings', async () => {
      await page.goto('/settings');
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      await page.getByRole('link', { name: 'Alerts', exact: true }).first().click();
      await expect(page).toHaveURL(/\/settings\/alerts$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
    });

    await test.step('save a webhook, a bot name and one rule off', async () => {
      await page.getByLabel('Discord webhook').fill(WEBHOOK);
      await page.getByLabel('Bot name').fill('QA bot');
      await page.getByRole('checkbox', { name: 'Backups are late' }).uncheck();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText('Alert settings saved.').first()).toBeVisible();
      await expect(
        page.getByText('A webhook is saved. Enter a new one to replace it.'),
      ).toBeVisible();
      await expect(page.getByLabel('Discord webhook')).toHaveValue('');
      await expect(page.getByLabel('Bot name')).toHaveValue('QA bot');
    });

    await test.step('the page never holds the address', async () => {
      expect(await page.content()).not.toContain('qa-token');
    });

    await test.step('send a test alert', async () => {
      await page.getByRole('button', { name: 'Send test alert' }).click();
      await expect(page.getByText('Test alert not sent').first()).toBeVisible({ timeout: 20_000 });
      await expect(
        page.getByText('Discord could not be reached. Try again in a moment.').first(),
      ).toBeVisible();
    });

    await test.step('the rules are kept after a reload', async () => {
      await page.reload();
      await expect(page.getByRole('checkbox', { name: 'Backups are late' })).not.toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'A job queue is backing up' })).toBeChecked();
    });

    await test.step('fits at 1280 and 390 px', async () => {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
        await capture(page, 'x-g05-alerts');
        await fits(page);
      }
    });

    await test.step('restore the tenant as it was', async () => {
      await page.getByRole('checkbox', { name: 'Remove the saved webhook' }).check();
      await page.getByLabel('Bot name').fill('Business OS');
      await page.getByLabel('Bot picture').fill('');
      await page.getByRole('checkbox', { name: 'Backups are late' }).check();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(
        page.getByText(
          'Paste the webhook address from the Discord channel: Edit channel > Integrations > Webhooks.',
        ),
      ).toBeVisible();
    });
  } finally {
    await context.close();
  }
});

test('an accountant cannot open alerts', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const { page, context } = await signInAs(browser, app, 'accountant');
  try {
    await page.goto('/settings/alerts');
    await expect(page).not.toHaveURL(/\/settings\/alerts$/);
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Alerts', exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
