// B1 to B3 prove the installable shell: the manifest, icons and worker are served and only the offline page and
// its files are stored; an offline navigation shows the styled offline page and reloads when back online; and
// signing out removes the worker and everything it stored.
// The app skips the service worker under a test robot (src/lib/pwa.ts), so this spec registers it itself.
// Offline is simulated with context.setOffline.
import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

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

async function cachedPaths(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
    }
    return paths.sort();
  });
}

test.describe('pwa', () => {
  test('pwa: manifest, icons and worker are served; only the offline page and its files are stored', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
    try {
      const { page } = signed;
      const res = await page.request.get('/manifest.webmanifest');
      expect(res.status()).toBe(200);
      const body = (await res.json()) as {
        name: string;
        display: string;
        icons: { src: string }[];
      };
      expect(body.name).toBe('Business OS');
      expect(body.display).toBe('standalone');
      expect(body.icons).toHaveLength(3);

      for (const path of ['/icons/192', '/icons/512']) {
        const icon = await page.request.get(path);
        expect(icon.status()).toBe(200);
        expect(icon.headers()['content-type']).toMatch(/^image\/png/);
      }

      await registerAndControl(page);
      expect(
        await page.evaluate(
          async () => (await navigator.serviceWorker.ready).active?.scriptURL ?? '',
        ),
      ).toMatch(/\/sw\.js$/);

      for (const path of ['/inbox', '/memos', '/settings']) {
        await page.goto(path);
        await expect(page.locator('h1').first()).toBeVisible();
      }

      const paths = await cachedPaths(page);
      expect(paths).toContain('/offline');
      expect(paths.some((p) => p.endsWith('.css'))).toBe(true);
      for (const p of paths) {
        // No page and no /api/ answer was stored.
        expect(p === '/offline' || p.startsWith('/_next/static/')).toBe(true);
      }
    } finally {
      await signed.context.close();
    }
  });

  test('pwa: an offline navigation shows the offline page, styled, and it reloads when back online', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
    try {
      const { page } = signed;
      await registerAndControl(page);
      await page.goto('/inbox');
      const onlineFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily);

      await signed.context.setOffline(true);
      await page.goto('/memos');
      await expect(page.getByRole('heading', { name: 'You are offline' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/memos');
      // The stored style file applied.
      expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toBe(
        onlineFont,
      );

      await signed.context.setOffline(false);
      // The online listener reloaded the page the person asked for.
      await expect(page.getByRole('heading', { level: 1, name: 'Memos' })).toBeVisible();
    } finally {
      await signed.context.close();
    }
  });

  test('pwa: signing out removes the worker and everything it stored', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const signed = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
    try {
      const { page } = signed;
      await registerAndControl(page);
      expect((await cachedPaths(page)).length).toBeGreaterThan(0);

      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.waitForURL((url) => url.pathname !== '/', { timeout: 60_000 });
      // The static confirm page: same origin, needs no session, registers nothing.
      await page.goto(new URL('/auth/logout', baseURL ?? 'https://app.localhost').toString());

      expect(await cachedPaths(page)).toEqual([]);
      expect(
        await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
      ).toBe(0);
    } finally {
      await signed.context.close();
    }
  });
});
