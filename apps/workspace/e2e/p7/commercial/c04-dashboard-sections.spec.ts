import { expect, test } from '@playwright/test';
import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test('management sees the four sections and downloads a CSV', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const { context, page } = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  try {
    await page.goto('/reports/commercial');
    for (const name of ['Pipeline', 'Quotations', 'Approvals waiting', 'Quotations expiring'])
      await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'What this shows' })).toHaveCount(4);
    await page.getByRole('link', { name: 'Next 7 days', exact: true }).click();
    await expect(page).toHaveURL(/[?&]expiringWithin=d7(&|$)/);
    const approvals = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Approvals waiting', exact: true }) });
    const download = page.waitForEvent('download');
    await approvals.getByRole('link', { name: 'Export CSV', exact: true }).click();
    expect((await download).suggestedFilename()).toMatch(/^approval_aging-\d{4}-\d{2}-\d{2}\.csv$/);
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, 'c04-dashboard-1280');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await capture(page, 'c04-dashboard-390');
  } finally {
    await context.close();
  }
});
