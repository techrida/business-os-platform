import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { signInAs } from './helpers/memo-flow';

test.describe.configure({ mode: 'serial' });

test('staff can open My time on desktop and mobile', async ({ browser, baseURL }) => {
  test.skip(
    process.env.BOS_E2E_P5 !== '1' || !process.env.BASE_URL || !process.env.BOS_DEV_PERSONAS_FILE,
    'Requires the Phase 5 staff stack',
  );
  const { page, context } = await signInAs(browser, baseURL!, 'depthead');
  try {
    await page.goto('/timesheets');
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.getByRole('heading', { name: 'Timesheets', level: 1 })).toBeVisible();
      await expect(page.getByRole('link', { name: 'My time', exact: true })).toBeInViewport();
      if (width === 1280)
        await expect(
          page.getByRole('link', { name: 'Source code (AGPL-3.0)' }).filter({ visible: true }),
        ).toHaveAttribute('href', 'https://github.com/techrida/business-os-platform');
      const directory = process.env.BOS_E2E_P5_EVIDENCE_DIR;
      if (directory)
        await page.screenshot({
          path: join(directory, `02-timesheets-${width}.png`),
          fullPage: true,
        });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
  } finally {
    await context.close();
  }
});
