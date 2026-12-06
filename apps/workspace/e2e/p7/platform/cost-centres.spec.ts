// Settings > Finance > Cost centres against the real stack: a founder adds, renames, deactivates and
// activates a cost centre, and an accountant (no admin.settings.write) cannot open the screen.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test('a founder adds, renames, deactivates and activates a cost centre', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  // A fresh code each run: there is no delete route and QA can repeat a spec.
  const code = 'QA' + Date.now().toString(36).toUpperCase();
  const first = 'QA centre ' + code;
  const second = 'QA renamed ' + code;
  const founder = await signInAs(browser, app, 'founder');
  const { page } = founder;
  const heading = page.getByRole('heading', { level: 1, name: 'Cost centres' });
  const deactivate = page.getByRole('button', {
    name: `Deactivate ${code} ${second}`,
    exact: true,
  });
  const activate = page.getByRole('button', {
    name: `Activate ${code} ${second}`,
    exact: true,
  });

  async function deactivateRow() {
    await deactivate.click();
    await page
      .getByRole('alertdialog')
      .or(page.getByRole('dialog'))
      .getByRole('button', { name: 'Deactivate cost centre' })
      .click();
    await expect(activate).toBeVisible();
  }

  try {
    await test.step('open Cost centres from the Settings menu', async () => {
      await page.goto('/settings');
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      await capture(page, 'x-c14-settings-index');
      await page.getByRole('link', { name: 'Cost centres', exact: true }).first().click();
      await expect(page).toHaveURL(/\/settings\/cost-centres$/);
      await expect(heading).toBeVisible();
    });

    await test.step('add a cost centre in the dialog', async () => {
      await page.getByRole('button', { name: 'New cost centre' }).click();
      await page.getByLabel('Code', { exact: true }).fill(code);
      await page.getByLabel('Name', { exact: true }).fill(first);
      await page.getByRole('button', { name: 'Create' }).click();
      await expect(
        page.getByRole('button', { name: `Rename ${code} ${first}`, exact: true }),
      ).toBeVisible();
    });

    await test.step('rename it', async () => {
      await page.getByRole('button', { name: `Rename ${code} ${first}`, exact: true }).click();
      await page.getByLabel(`New name for ${code} ${first}`).fill(second);
      await page.getByRole('button', { name: 'Save name' }).click();
      await expect(deactivate).toBeVisible();
    });

    await test.step('deactivate it after the confirmation', async () => {
      await deactivateRow();
    });

    await test.step('activate it in one click', async () => {
      await activate.click();
      await expect(deactivate).toBeVisible();
    });

    await test.step('fits at 1280 and 390 px', async () => {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(heading).toBeVisible();
        await capture(page, 'x-c14-cost-centres');
        await fits(page);
      }
    });

    await test.step('leave no extra active cost centre behind', async () => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await deactivateRow();
    });
  } finally {
    await founder.context.close();
  }
});

test('an accountant cannot open cost centres', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const accountant = await signInAs(browser, app, 'accountant');
  const { page } = accountant;
  try {
    await page.goto('/settings/cost-centres');
    await expect(page).not.toHaveURL(/\/settings\/cost-centres$/);
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Cost centres', exact: true })).toHaveCount(0);
  } finally {
    await accountant.context.close();
  }
});
