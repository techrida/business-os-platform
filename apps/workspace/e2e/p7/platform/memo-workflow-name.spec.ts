// Settings > Workflows against the real stack: the memo approval route is called "Memo approval" (X-C28,
// follow-up memos#5). A new install gets the name from the seed; an existing one from migration 0317.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

test('Settings > Workflows calls the memo route "Memo approval"', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const { context, page } = await signInAs(browser, baseURL!, 'founder');
  try {
    await page.goto('/settings/workflows');
    await expect(page.locator('summary').getByText('Memo approval', { exact: true })).toBeVisible();
    await expect(page.getByText('Test memo approval')).toHaveCount(0);

    await page.setViewportSize({ width: 1280, height: 844 });
    await capture(page, `x-c28-workflows-${shortSha}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await capture(page, `x-c28-workflows-${shortSha}`);
  } finally {
    await context.close();
  }
});
