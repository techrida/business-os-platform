// Settings > Integrations > API clients against the real stack (X-S09): a Founder creates a client, sees its token
// once and revokes it; an accountant has no menu entry and is sent away from the page.
import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const PATH = '/settings/integrations/api-clients';

/**
 * Whether the secret is anywhere on the page. Only the boolean reaches an assertion: a locator or a failed
 * `toContain` would copy the token into the Playwright report that QA uploads.
 */
async function tokenOnPage(page: Page, token: string): Promise<boolean> {
  return (await page.locator('body').innerText()).includes(token);
}

test('api clients: a founder creates an API client, sees the token once and revokes it', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  // A new name each run: there is no delete, so every run leaves one revoked client behind.
  const name = 'QA client ' + Date.now().toString(36);
  const { context, page } = await signInAs(browser, app, 'founder');
  try {
    await test.step('Settings > Integrations opens API clients', async () => {
      await page.goto('/settings');
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      await page.getByRole('link', { name: 'Integrations', exact: true }).first().click();
      await expect(page).toHaveURL(new RegExp(PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
      await expect(page.getByRole('heading', { level: 1, name: 'API clients' })).toBeVisible();
    });

    let token = '';
    await test.step('create a client that may create leads', async () => {
      await page.getByRole('button', { name: 'New API client' }).click();
      await page.getByLabel('Name').fill(name);
      const tick = page.getByRole('checkbox', { name: 'Create leads' });
      if (!(await tick.isChecked())) await tick.click();
      await page.getByRole('button', { name: 'Create', exact: true }).click();
    });

    await test.step('the token is shown once', async () => {
      await expect(page.getByText('This token is shown once. Copy it now.')).toBeVisible();
      token = (await page.getByTestId('token-once-value').textContent()) ?? '';
      expect(token.length).toBeGreaterThanOrEqual(20);
      await expect(page.getByRole('button', { name: 'Copy token' })).toBeVisible();
      await page.getByRole('button', { name: 'Done' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(await tokenOnPage(page, token), 'the token is still on the page').toBe(false);
    });

    const row = page.getByRole('row').filter({ hasText: name });
    await test.step('after a reload the client is listed and the token is gone', async () => {
      await page.reload();
      await expect(row).toContainText('Active');
      expect(await tokenOnPage(page, token), 'the token is still on the page').toBe(false);
    });

    await test.step('revoke asks first, then the client is revoked', async () => {
      await page.getByRole('button', { name: `Revoke ${name}` }).click();
      await page.getByRole('button', { name: 'Revoke API client' }).click();
      await expect(page.getByText(`Revoked ${name}. Its token no longer works.`)).toBeVisible();
      await expect(row).toContainText('Revoked');
      await expect(page.getByRole('button', { name: `Revoke ${name}` })).toHaveCount(0);
    });

    await test.step('evidence at 1280 and 390 px', async () => {
      await captureBoth(page, 'x-s09-api-clients');
    });

    await test.step('a phone sees the list without write controls and no sideways scroll', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: 'API clients' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'New API client' })).toBeHidden();
      await fits(page);
    });
  } finally {
    await context.close();
  }
});

test('api clients: an accountant cannot open API clients', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, app, 'accountant');
  try {
    await page.goto(PATH);
    await expect(page).not.toHaveURL(new RegExp(PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'API clients' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Integrations', exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
