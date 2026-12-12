// C04: the four Commercial dashboard sections and a CSV export. Management sees the two new sections,
// switches the expiring window through the address and downloads the approvals section as CSV.
import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

const section = (page: Page, name: string) =>
  page.locator('section').filter({ has: page.getByRole('heading', { level: 2, name }) });

test('management sees the four sections and downloads a CSV', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, appBase, 'founder');
  try {
    const { page } = founder;

    await test.step('the dashboard shows all four sections with their definitions', async () => {
      await page.goto('/reports/commercial');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Commercial dashboard' }),
      ).toBeVisible();
      for (const name of ['Pipeline', 'Quotations', 'Approvals waiting', 'Quotations expiring']) {
        await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
      }
      await expect(page.getByRole('button', { name: 'What this shows' })).toHaveCount(4);
    });

    await test.step('the expiring window lives in the address', async () => {
      await section(page, 'Quotations expiring')
        .getByRole('link', { name: 'Next 7 days', exact: true })
        .click();
      await expect(page).toHaveURL(/[?&]expiringWithin=d7(&|$)/);
    });

    await test.step('a section exports its rows as CSV', async () => {
      const download = page.waitForEvent('download');
      await section(page, 'Approvals waiting')
        .getByRole('link', { name: 'Export CSV', exact: true })
        .click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/^approval_aging-\d{4}-\d{2}-\d{2}\.csv$/);
    });

    await test.step('the dashboard fits a phone', async () => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await capture(page, 'c04-commercial-dashboard-1280');
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(
        page.getByRole('heading', { level: 1, name: 'Commercial dashboard' }),
      ).toBeVisible();
      await capture(page, 'c04-commercial-dashboard-390');
      await fits(page);
    });
  } finally {
    await founder.context.close();
  }
});
