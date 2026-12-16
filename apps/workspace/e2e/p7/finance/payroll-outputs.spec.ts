// Statutory reports browser check (P7 F32, W-B1): the Founder opens Statutory reports at 390 px; the page shows
// the empty prompt when there is no locked run to show, or a report table when the demo stack has one.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test('the Founder opens Statutory reports', async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  try {
    const { page } = founder;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/payroll/reports');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Statutory reports' }),
    ).toBeVisible();
    const empty = page.getByText('Choose a locked payroll run.');
    const table = page.getByRole('table').first();
    await expect(async () => {
      const shown =
        (await empty.count()) > 0
          ? await empty.first().isVisible()
          : ((await table.count()) > 0 && (await table.isVisible()));
      expect(shown).toBe(true);
    }).toPass({ timeout: 15_000 });
    await fits(page);
    await page.screenshot({
      path: testInfo.outputPath('f32-payroll-reports-390.png'),
      fullPage: true,
    });
    await capture(page, 'f32-payroll-reports');
  } finally {
    await founder.context.close();
  }
});
