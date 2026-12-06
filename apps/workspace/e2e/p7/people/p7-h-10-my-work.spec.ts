// My record against the real stack (P7 unit H10, browser checks E1 and E2): an employee opens "My work" and the
// "Details" tab on a 360 px phone; a line manager sees the "My team" block. Read only. Relies on the demo employee
// records H10 adds to the demo seed (tools/seed-zitadel/src/demo/people.ts): Anita Break (employee) and Tim Sheet
// (employee2) report to Manny Jer (linemanager).
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';

test('an employee opens My work and My record on a phone', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, app, 'employee');
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/me');
    await expect(page.getByRole('heading', { level: 1, name: 'My work' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'My record' })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('h10-my-work-employee-360.png'),
      fullPage: true,
    });

    const tabs = page.getByRole('navigation', { name: 'My work' });
    await tabs.getByRole('link', { name: 'Details' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'My record' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Employment' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Personal details' })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('h10-my-record-employee-360.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
  }
});

test('a line manager sees My team', async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, app, 'linemanager');
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/me');
    await expect(page.getByRole('heading', { name: 'My team' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Waiting for your decision' })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('h10-my-work-linemanager-360.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
  }
});
