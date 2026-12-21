// C08: sessions can be reviewed and revoked from the profile dialog. Sending an admin password
// reset email leaves the person's active session signed in; completing the reset is not part of this check.
import { execFileSync } from 'node:child_process';

import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { waitForMessage, sentTo } from '../../helpers/mailpit';
import { captureBoth, fits } from '../../helpers/p5-project';
import { persona } from '../../helpers/personas';
import { signInOnZitadel } from '../../helpers/zitadel-login';

const authOrigin = process.env.BOS_E2E_AUTH_ORIGIN ?? 'https://auth.localhost';

function testedSha(): string {
  return execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  }).trim();
}

async function openSessions(page: Page) {
  await page.getByRole('button', { name: /^Your profile:/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Your profile' });
  const sessions = dialog.getByRole('region', { name: 'Sessions' });
  await expect(sessions.getByRole('heading', { name: 'Sessions', exact: true })).toBeVisible();
  await expect(sessions.getByText('Loading your sessions', { exact: true })).toBeHidden();
  return { dialog, sessions, items: sessions.getByRole('list').first().getByRole('listitem') };
}

async function revokeAnOtherSession(page: Page): Promise<'revoked' | 'step-up'> {
  const { items } = await openSessions(page);
  const other = items.filter({ hasNotText: 'This device' }).first();
  await expect(other).toBeVisible();
  await other.getByRole('button', { name: 'Sign out', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Sign out this session?' });
  await confirmation.getByRole('button', { name: 'Sign out', exact: true }).click();

  const result = await Promise.race([
    page
      .getByText('Session signed out.', { exact: true })
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(
        () => 'revoked' as const,
        () => null,
      ),
    page
      .waitForURL((url) => url.origin === authOrigin, { timeout: 30_000 })
      .then(
        () => 'step-up' as const,
        () => null,
      ),
  ]);
  if (result === null)
    throw new Error('Session revoke neither completed nor requested fresh sign-in.');
  return result;
}

test('a person signs out their other session from the profile dialog', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const appURL = baseURL ?? 'https://app.localhost';
  const appOrigin = new URL(appURL).origin;
  const contexts: BrowserContext[] = [];
  try {
    // Fresh sign-ins make these distinct server sessions even when a saved browser state exists.
    const a = await signInAs(browser, appURL, 'sales2', { fresh: true });
    contexts.push(a.context);
    const b = await signInAs(browser, appURL, 'sales2', { fresh: true });
    contexts.push(b.context);

    await test.step('A sees two sessions and one is marked as this device', async () => {
      const { dialog, sessions, items } = await openSessions(a.page);
      await expect(items).toHaveCount(2);
      await expect(sessions.getByText('This device', { exact: true })).toHaveCount(1);
      await captureBoth(a.page, `c08-sessions-${testedSha()}`);
      await dialog.locator('footer').getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toBeHidden();
      await a.page.setViewportSize({ width: 390, height: 844 });
      await fits(a.page);
    });

    await test.step('A signs out the other browser, completing fresh sign-in if required', async () => {
      await a.page.setViewportSize({ width: 1280, height: 720 });
      let result = await revokeAnOtherSession(a.page);
      if (result === 'step-up') {
        await signInOnZitadel(a.page, persona('sales2'), appOrigin);
        await a.page.goto('/');
        await expect(a.page).toHaveURL((url) => url.origin === appOrigin);
        result = await revokeAnOtherSession(a.page);
      }
      expect(result).toBe('revoked');
      await expect(a.page.getByText('Session signed out.', { exact: true })).toBeVisible();
    });

    await test.step('B is signed out at its next page and A still has one session', async () => {
      await b.page.goto('/');
      await expect(b.page).toHaveURL((url) => url.origin === authOrigin, { timeout: 30_000 });

      await a.page.goto('/');
      await expect(a.page).toHaveURL((url) => url.origin === appOrigin);
      await expect(a.page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
      await a.page.setViewportSize({ width: 1280, height: 844 });
      const { dialog, sessions, items } = await openSessions(a.page);
      await expect(items).toHaveCount(1);
      await expect(sessions.getByText('This device', { exact: true })).toHaveCount(1);
      await expect(dialog.getByRole('button', { name: 'Sign out all other sessions' })).toHaveCount(
        0,
      );
      await a.page.setViewportSize({ width: 390, height: 844 });
      await fits(a.page);
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("sending an admin's password reset email does not end the person's session", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const appURL = baseURL ?? 'https://app.localhost';
  const appOrigin = new URL(appURL).origin;
  const contexts: BrowserContext[] = [];
  try {
    const a = await signInAs(browser, appURL, 'sales2', { fresh: true });
    contexts.push(a.context);
    const founder = await signInAs(browser, appURL, 'founder', { fresh: true });
    contexts.push(founder.context);

    const started = Date.now();
    await founder.page.goto('/settings/users');
    const reset = founder.page.getByRole('button', {
      name: /^Send password reset email to Dev Sales Two(?: · sales2@dev\.bos\.test)?$/,
    });
    await expect(reset).toBeVisible();
    await reset.click();
    const confirmation = founder.page.getByRole('dialog', {
      name: 'Send a password reset email?',
    });
    await confirmation.getByRole('button', { name: 'Send email', exact: true }).click();

    await waitForMessage(
      (message) => sentTo(message, 'sales2@dev.bos.test') && Date.parse(message.Created) >= started,
      'password reset for sales2',
    );

    await a.page.reload();
    await expect(a.page).toHaveURL((url) => url.origin === appOrigin);
    await expect(a.page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
