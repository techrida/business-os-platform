// X-C05: the staff-only and no-access pages offer a sign-in with a different account, and the
// sign-in and notice pages fit at 200% zoom (640 px wide) and in German.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { persona } from '../../helpers/personas';
import { expectZitadelCredentialForm, signInOnZitadel } from '../../helpers/zitadel-login';

const authOrigin = process.env.BOS_E2E_AUTH_ORIGIN ?? 'https://auth.localhost';
const appURL = (baseURL: string | undefined) => baseURL ?? 'https://app.localhost';
const signedInHeading = /^(Welcome back|Good (morning|afternoon|evening)(, .+)?)$/;

test('a visitor on /no-access starts a sign-in with a different account', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL: appURL(baseURL),
    storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await context.newPage();
    await test.step('open /no-access without a session', async () => {
      await page.goto('/no-access');
      await expect(page.getByRole('heading', { name: "You don't have access yet" })).toBeVisible();
    });
    await test.step('the link opens the sign-in name step', async () => {
      await page.getByRole('link', { name: 'Sign in with a different account' }).click();
      await expect.poll(() => new URL(page.url()).origin).toBe(authOrigin);
      await expectZitadelCredentialForm(page);
    });
  } finally {
    await context.close();
  }
});

test('a customer on /staff-only signs in as staff with a different account', async ({
  browser,
  baseURL,
}) => {
  const appOrigin = new URL(appURL(baseURL)).origin;
  const { context, page } = await signInAs(browser, appURL(baseURL), 'customer');
  try {
    await test.step('the customer lands on /staff-only', async () => {
      await expect(page).toHaveURL(`${appOrigin}/staff-only`);
      await expect(
        page.getByRole('heading', { name: 'This is the staff workspace' }),
      ).toBeVisible();
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await capture(page, 'x-c05-staff-only');
        await fits(page);
      }
    });
    await test.step('the link asks for another account', async () => {
      await page.getByRole('link', { name: 'Sign in with a different account' }).click();
      await expect.poll(() => new URL(page.url()).origin).toBe(authOrigin);
      await signInOnZitadel(page, persona('sales'), appOrigin);
    });
    await test.step('the staff member reaches the workspace', async () => {
      await expect(page).toHaveURL(`${appOrigin}/`);
      await expect(page.getByRole('heading', { name: signedInHeading })).toBeVisible();
    });
  } finally {
    await context.close();
  }
});

test('sign-in and notice pages fit at 200% zoom and in German', async ({ browser, baseURL }) => {
  for (const [locale, tag] of [
    ['de-DE', 'de'],
    ['en-US', 'en'],
  ] as const) {
    // 640 px is a 1280 px screen at 200% zoom.
    for (const width of [640, 390]) {
      await test.step(`${locale} at ${width} px`, async () => {
        const context = await browser.newContext({
          baseURL: appURL(baseURL),
          locale,
          viewport: { width, height: 720 },
          storageState: { cookies: [], origins: [] },
        });
        try {
          const page = await context.newPage();
          await page.goto('/');
          await expect.poll(() => new URL(page.url()).origin).toBe(authOrigin);
          // The field's name, not its label, so it works in German.
          await expect(page.locator('input[name="loginName"]')).toBeVisible();
          await fits(page);
          await capture(page, `x-c05-login-${tag}`);

          await page.goto('/no-access');
          await expect(
            page.getByRole('heading', { name: "You don't have access yet" }),
          ).toBeVisible();
          await fits(page);
          await capture(page, `x-c05-no-access-${tag}`);

          await page.goto('/auth/error?code=idp_error');
          await expect(
            page.getByRole('heading', { name: 'We could not sign you in' }),
          ).toBeVisible();
          await fits(page);
          await capture(page, `x-c05-auth-error-${tag}`);
        } finally {
          await context.close();
        }
      });
    }
  }
});
