import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('settings denied page hydrates cleanly and the tab icon loads', async ({
  browser,
  baseURL,
}) => {
  const { context, page } = await signInAs(browser, baseURL!, 'sales');
  try {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto('/settings/denied');
    await expect(page.getByText("You don't have access to Settings")).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(errors.filter((text) => /#418|Hydration|did not match/i.test(text))).toEqual([]);

    const href = await page.locator('link[rel="icon"]').first().getAttribute('href');
    expect(href).toBeTruthy();
    const response = await page.request.get(href!);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('image/svg+xml');

    await fits(page);
    await captureBoth(page, `x-c25-settings-denied-${process.env.BOS_E2E_COMMIT ?? 'local'}`);
  } finally {
    await context.close();
  }
});
