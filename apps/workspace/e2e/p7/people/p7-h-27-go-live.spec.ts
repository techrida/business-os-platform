// Settings > People > Go-live checklist (P7 unit H27, browser check E1).
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

test('HR sees the go-live checklist', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const hr = await signInAs(browser, app, 'hrhead');
  try {
    const { page } = hr;
    await page.goto('/settings/people/go-live');
    await expect(page.getByRole('heading', { level: 1, name: 'Go-live checklist' })).toBeVisible();
    const checklist = page.getByRole('region', { name: 'Go-live checklist' });
    const rows = checklist.getByRole('listitem');
    await expect(rows).toHaveCount(21);
    for (const row of await rows.all()) {
      await expect(row.getByText(/^(Empty|Not confirmed|Done)$/)).toBeVisible();
    }
    await expect(
      page.getByRole('heading', {
        name: /^(Not ready for real use|Ready\. An adviser must still confirm the values\.)$/,
      }),
    ).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({
      path: 'e2e/p7/people/__evidence__/h27-go-live-1280.png',
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(rows.first()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: 'e2e/p7/people/__evidence__/h27-go-live-390.png',
      fullPage: true,
    });
  } finally {
    await hr.context.close();
  }
});
