// Unsent text survives an offline reload and is cleared on save and on sign-out (US-709 cheap form).
// The app skips the service worker under a test robot, so this test registers it itself.
// Offline is simulated with context.setOffline.
import { expect, test, type Page } from '@playwright/test';

import { capture } from '../../helpers/p5-project';
import { signInAs, type Signed } from '../../helpers/memo-flow';

async function registerAndControl(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
}

async function keptDrafts(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Object.keys(window.localStorage)
      .filter((key) => key.startsWith('bos.draft.'))
      .sort(),
  );
}

test.describe('local drafts', () => {
  test('local drafts: a lead note survives an offline reload and is cleared when logged', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const appBase = baseURL ?? 'https://app.localhost';
    const signed: Signed = await signInAs(browser, appBase, 'founder');
    try {
      const { page } = signed;
      await registerAndControl(page);
      await page.goto('/leads');
      await page
        .getByRole('table', { name: 'Leads' })
        .locator('tbody tr')
        .first()
        .getByRole('link')
        .first()
        .click();
      await page.waitForURL(/\/leads\/[0-9a-f-]{36}$/, { timeout: 30_000 });
      const leadUrl = page.url();

      const note = page.getByRole('region', { name: 'Log activity' });
      await expect(note).toBeVisible();
      const subject = `Unsent note ${new Date().toISOString()}`;
      await note.getByLabel('What it was about').fill(subject);
      await note.getByLabel('Details').fill('Typed before the connection dropped.');
      expect(await keptDrafts(page)).toHaveLength(2);

      await signed.context.setOffline(true);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
      await capture(page, 'x-m03-offline');

      await signed.context.setOffline(false);
      await expect(note).toBeVisible({ timeout: 30_000 });
      expect(page.url()).toBe(leadUrl);
      await expect(note.getByLabel('What it was about')).toHaveValue(subject);
      await expect(note.getByLabel('Details')).toHaveValue('Typed before the connection dropped.');
      await capture(page, 'x-m03-restored');

      await note.getByRole('radio', { name: 'Note' }).click();
      await note.getByRole('button', { name: 'Log activity' }).click();
      await expect(page.getByText('Activity logged.')).toBeVisible();
      expect(await keptDrafts(page)).toEqual([]);
      await page.reload();
      await expect(note.getByLabel('What it was about')).toHaveValue('');
    } finally {
      await signed.context.close();
    }
  });

  test('local drafts: a time entry description comes back after a reload and is removed on sign-out', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const appBase = baseURL ?? 'https://app.localhost';
    const signed: Signed = await signInAs(browser, appBase, 'founder');
    try {
      const { page } = signed;
      await page.goto('/timesheets');
      const entry = page.getByRole('region', { name: 'Log time' });
      await entry.getByLabel('Description').fill('Unsent work description');

      await page.reload();
      await expect(entry.getByLabel('Description')).toHaveValue('Unsent work description');

      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.waitForURL((url) => url.pathname !== '/timesheets', { timeout: 60_000 });
      await page.goto(new URL('/auth/logout', appBase).toString());
      expect(await keptDrafts(page)).toEqual([]);
    } finally {
      await signed.context.close();
    }
  });
});
