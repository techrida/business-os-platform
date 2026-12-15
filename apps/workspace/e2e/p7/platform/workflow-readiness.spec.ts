import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('workflow readiness: the founder sees who can approve today', async ({ browser, baseURL }) => {
  const app = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, app, 'founder');
  const { page } = founder;
  try {
    await page.goto('/settings/workflows');
    await expect(page.getByRole('heading', { name: 'Who can approve today' })).toBeVisible();
    await expect(
      page.getByText(/Every workflow in use has someone|Some approvals would stop today/).first(),
    ).toBeVisible();

    await captureBoth(page, 'x-c36-readiness');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
  } finally {
    await founder.context.close();
  }
});
