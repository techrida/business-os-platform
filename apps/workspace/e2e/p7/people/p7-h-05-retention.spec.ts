// Settings > People > Retention against the real stack (P7 unit H05, browser check E1): the Founder sees the six data
// classes, each with its field and its own Save, and the page still shows the first field at phone width. Read only:
// it saves nothing, so no other spec is affected.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

const LABELS = [
  'Check-in photos',
  'Check-in locations',
  'Device punches',
  'Leave evidence',
  'Employee files',
  'Performance reviews',
];

test('the Founder sees six retention rows with a field and a Save each, also at phone width', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  try {
    const { page } = founder;
    await page.goto('/settings/people/retention');
    await expect(page.getByRole('heading', { level: 1, name: 'Retention' })).toBeVisible();
    for (const label of LABELS) {
      await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
    }
    await expect(page.getByLabel('Keep for (months)')).toHaveCount(6);
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(6);

    await page.setViewportSize({ width: 360, height: 800 });
    await expect(page.getByLabel('Keep for (months)').first()).toBeVisible();
    await page.screenshot({
      path: 'e2e/p7/people/__evidence__/h05-retention-360.png',
      fullPage: true,
    });
  } finally {
    await founder.context.close();
  }
});
