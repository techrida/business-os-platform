import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { signInAs } from '../../workspace/e2e/helpers/memo-flow';

test.describe.configure({ mode: 'serial' });

const adminState = process.env.PORTAL_E2E_CUSTOMER_ADMIN_STATE;
const userState = process.env.PORTAL_E2E_CUSTOMER_USER_STATE;
const evidence = process.env.BOS_E2E_P5_EVIDENCE_DIR;
const portal = process.env.PORTAL_E2E_BASE_URL;

/** A page with the customer user's saved fixture session lands on the ZITADEL sign-in page. */
async function expectCustomerSignedOut(browser: Browser) {
  const context = await browser.newContext({ baseURL: portal!, storageState: userState! });
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page).toHaveURL(/\/ui\/v2\/login\//, { timeout: 30_000 });
  } finally {
    await context.close();
  }
}

/** Deactivating the customer user ends their sessions, so the later specs need a fresh saved sign-in. */
async function saveFreshCustomerSignIn(browser: Browser) {
  const { context, page } = await signInAs(browser, portal!, 'customer', { fresh: true });
  try {
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL((url) => url.origin === new URL(portal!).origin);
    await context.storageState({ path: userState! });
  } finally {
    await context.close();
  }
}
test.skip(
  process.env.BOS_E2E_P5 !== '1' || !process.env.PORTAL_E2E_BASE_URL,
  'Requires the Phase 5 portal stack',
);

test.describe('Company administrator', () => {
  test.skip(!adminState || !existsSync(adminState), 'Requires a signed-in customer administrator');
  test.use({ storageState: adminState });

  test('company users and invitation controls fit desktop and mobile', async ({ page }) => {
    await page.goto('/users');
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.getByRole('heading', { name: 'Company users' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Invite user' })).toBeInViewport();
      await expect(
        page.getByRole('contentinfo').getByRole('link', { name: /Source code.*AGPL/ }),
      ).toBeVisible();
      if (evidence)
        await page.screenshot({
          path: join(evidence, `01-company-users-${width}.png`),
          fullPage: true,
        });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  });

  test('the administrator deactivates and reactivates the seeded customer user', async ({
    browser,
    page,
  }) => {
    test.skip(
      !userState || !existsSync(userState) || !process.env.BOS_DEV_PERSONAS_FILE,
      'Requires the customer user sign-in state and the personas file',
    );
    test.setTimeout(180_000);
    await page.goto('/users');
    const row = page.getByRole('row').filter({ hasText: 'customer@dev.bos.test' });
    const button = (name: string) => row.getByRole('button', { name, exact: true });
    async function change(name: string) {
      await button(name).click();
      await page
        .getByRole('dialog', { name: name + ' user' })
        .getByRole('button', { name, exact: true })
        .click();
      await expect(page.getByRole('dialog')).toBeHidden();
    }
    await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
    try {
      try {
        await change('Deactivate');
        await page.reload();
        await expect(row.getByRole('cell', { name: 'Disabled', exact: true })).toBeVisible();
        await expectCustomerSignedOut(browser);
      } finally {
        await page.reload();
        const status = row.getByRole('cell', { name: /^(Active|Disabled)$/ });
        await expect(status).toBeVisible();
        if ((await status.innerText()) === 'Disabled') await change('Reactivate');
        await page.reload();
        await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
      }
      // Reactivating never brings the session from before the deactivation back.
      await expectCustomerSignedOut(browser);
    } finally {
      await saveFreshCustomerSignIn(browser);
    }
  });

  test('an invitation persists as an invited customer user', async ({ page }) => {
    const email = `p5-${randomUUID()}@example.test`;
    await page.goto('/users');
    await page.getByRole('button', { name: 'Invite user' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite user' });
    await dialog.getByLabel('First name').fill('Phase');
    await dialog.getByLabel('Last name').fill('Five');
    await dialog.getByLabel('Email').fill(email);
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    const row = page.getByRole('row').filter({ hasText: email });
    await expect(row.getByRole('cell', { name: 'Customer user' })).toBeVisible();
    await expect(row.getByRole('cell', { name: 'Invited' })).toBeVisible();
  });
});

test.describe('Ordinary company user', () => {
  test.skip(!userState || !existsSync(userState), 'Requires a signed-in customer user');
  test.use({ storageState: userState });

  test('the users screen and its list API refuse the customer user', async ({ page }) => {
    await page.goto('/users');
    await expect(page).toHaveURL(/\/no-access$/);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible();
    expect((await page.request.get('/api/users')).status()).toBe(403);
  });
});
