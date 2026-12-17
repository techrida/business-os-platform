import { expect, test } from '@playwright/test';

import { captureBoth, fits } from '../../helpers/p5-project';
import { signInAs, type Signed } from '../../helpers/memo-flow';

declare global {
  interface Window {
    __mutations: number;
  }
}

test('shell renders: typing in the menu and collapsing leave the page untouched', async ({
  browser,
  baseURL,
}) => {
  const app = baseURL ?? 'https://app.localhost';
  const opened: Signed[] = [];

  try {
    const founder = await signInAs(browser, app, 'founder');
    opened.push(founder);
    const page = founder.page;

    await page.goto('/inbox');
    await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
    await page.evaluate(() => {
      const main = document.getElementById('main');
      if (!main) throw new Error('Expected the page main element');

      window.__mutations = 0;
      new MutationObserver((list) => {
        for (const mutation of list) {
          window.__mutations += mutation.addedNodes.length + mutation.removedNodes.length;
        }
      }).observe(main, { childList: true, subtree: true });
    });

    const expandSidebar = page.getByRole('button', { name: 'Expand sidebar' });
    if (await expandSidebar.isVisible()) await expandSidebar.click();
    // On wide screens the header GlobalSearch drives the shell navQuery store; the sidebar drawer search is mobile-only.
    const search = page
      .locator('header[data-shell-header]')
      .getByRole('searchbox', { name: 'Search', exact: true });
    await search.pressSequentially('Inb');
    await search.clear();
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();

    const mutationCount = () => page.evaluate(() => window.__mutations);
    await expect.poll(mutationCount).toBe(0);
    await expect(page.locator('main#main')).toHaveCount(1);
    await captureBoth(page, 'x-c35-shell');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Open menu' }).click();
    const drawerSearch = page.getByRole('searchbox', { name: 'Search menu', exact: true });
    await drawerSearch.pressSequentially('Inb');
    await drawerSearch.clear();
    await page.getByRole('button', { name: 'Close menu' }).click();
    await expect.poll(mutationCount).toBe(0);
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
