// Settings > Integrations > Connections against the real stack (X-S07): a Founder adds echo connections, sees a
// failed and a passing test, opens a call log and disables them; an accountant cannot open the screen.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const PATH = '/settings/integrations/connections';
const isConnectionsPath = (url: URL) => url.pathname === PATH;

test('connections: a founder adds echo connections, sees a failed and a passing test, and disables them', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  // A new name each run: there is no delete, so every run leaves a disabled connection behind.
  const name = 'QA echo ' + Date.now().toString(36);
  const okName = name + ' ok';
  const { context, page } = await signInAs(browser, app, 'founder');
  try {
    await test.step('Settings > Integrations opens Connections', async () => {
      await page.goto('/settings');
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      await page.getByRole('main').getByRole('link', { name: 'Integrations', exact: true }).click();
      await page
        .getByRole('navigation', { name: 'Integrations views', exact: true })
        .getByRole('link', { name: 'Connections', exact: true })
        .click();
      await expect(page).toHaveURL(isConnectionsPath);
      await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
    });

    await test.step('add a connection whose test fails', async () => {
      await page.getByRole('button', { name: 'Add connection', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Add connection', exact: true });
      await expect(dialog).toBeVisible();
      await chooseOption(selectByLabel(dialog, 'Service'), 'echo');
      await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
      await dialog
        .getByRole('textbox', { name: 'Settings', exact: true })
        .fill('{"failTest": true}');
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByText(`Added ${name}.`)).toBeVisible();
      await expect(dialog).toHaveCount(0);
    });

    const card = page.getByRole('region', { name, exact: true });
    await test.step('the failed test keeps the connection untested and shows the reason', async () => {
      await expect(card.getByText('Not tested yet')).toBeVisible();
      await expect(card.getByText('Last success')).toBeVisible();
      await expect(card.getByText('Never')).toBeVisible();
      await page.getByRole('button', { name: `Test connection ${name}`, exact: true }).click();
      await expect(page.getByText('The test failed: echo test was asked to fail')).toBeVisible();
      await expect(card.getByText('Not tested yet')).toBeVisible();
      await expect(card.getByText('echo test was asked to fail')).toBeVisible();
    });

    await test.step('add a second connection that will pass', async () => {
      await page.getByRole('button', { name: 'Add connection', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Add connection', exact: true });
      await expect(dialog).toBeVisible();
      await chooseOption(selectByLabel(dialog, 'Service'), 'echo');
      await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(okName);
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByText(`Added ${okName}.`)).toBeVisible();
      await expect(dialog).toHaveCount(0);
    });

    const okCard = page.getByRole('region', { name: okName, exact: true });
    await test.step('a passing test makes it active', async () => {
      await page.getByRole('button', { name: `Test connection ${okName}`, exact: true }).click();
      await expect(page.getByText('The connection works. It is active.')).toBeVisible({
        timeout: 20_000,
      });
      await expect(okCard.getByText('Active')).toBeVisible();
    });

    await test.step('the call log opens empty and is captured', async () => {
      await page.getByRole('link', { name: okName, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: okName })).toBeVisible();
      await expect(page.getByRole('link', { name: 'All calls', exact: true })).toBeVisible();
      await expect(page.getByText('No calls yet')).toBeVisible();
      await captureBoth(page, 'x-s07-connection-calls');
      await page
        .getByRole('navigation', { name: 'Breadcrumb', exact: true })
        .getByRole('link', { name: 'Connections', exact: true })
        .click();
      await expect(page).toHaveURL(isConnectionsPath);
      await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
      await captureBoth(page, 'x-s07-connections');
    });

    await test.step('a phone hides write controls and never scrolls sideways', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
      await expect(okCard).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Add connection', exact: true, includeHidden: true }),
      ).toBeHidden();
      await expect(
        okCard.getByRole('button', {
          name: `Test connection ${okName}`,
          exact: true,
          includeHidden: true,
        }),
      ).toBeHidden();
      await expect(
        okCard.getByRole('button', {
          name: `Disable ${okName}`,
          exact: true,
          includeHidden: true,
        }),
      ).toBeHidden();
      await fits(page);
      await page.getByRole('link', { name: okName, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: okName })).toBeVisible();
      await fits(page);
      await page.setViewportSize({ width: 1280, height: 844 });
      await page
        .getByRole('navigation', { name: 'Breadcrumb', exact: true })
        .getByRole('link', { name: 'Connections', exact: true })
        .click();
      await expect(page).toHaveURL(isConnectionsPath);
      await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
    });

    await test.step('disable both connections', async () => {
      await page.getByRole('button', { name: `Disable ${okName}`, exact: true }).click();
      const disableOkDialog = page.getByRole('dialog', {
        name: `Disable ${okName}?`,
        exact: true,
      });
      await expect(disableOkDialog).toBeVisible();
      await disableOkDialog
        .getByRole('button', { name: 'Disable connection', exact: true })
        .click();
      await expect(page.getByText(`Disabled ${okName}.`)).toBeVisible();
      await expect(okCard.getByText('Disabled')).toBeVisible();
      await expect(
        page.getByRole('button', { name: `Test connection ${okName}`, exact: true }),
      ).toHaveCount(0);

      await page.getByRole('button', { name: `Disable ${name}`, exact: true }).click();
      const disableDialog = page.getByRole('dialog', { name: `Disable ${name}?`, exact: true });
      await expect(disableDialog).toBeVisible();
      await disableDialog.getByRole('button', { name: 'Disable connection', exact: true }).click();
      await expect(page.getByText(`Disabled ${name}.`)).toBeVisible();
    });
  } finally {
    await context.close();
  }
});

test('connections: an accountant cannot open connections', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, app, 'accountant');
  try {
    await page.goto(PATH);
    await expect(page).not.toHaveURL(new RegExp(PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Connections', exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
