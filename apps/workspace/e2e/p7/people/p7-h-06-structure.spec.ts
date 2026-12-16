import { expect, test } from '@playwright/test';
import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

test('everyone sees the structure and a manager sees direct reports only', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const employee = await signInAs(browser, app, 'employee');
  try {
    await employee.page.goto('/people/structure');
    await expect(employee.page.getByRole('link', { name: 'Manny Jer' })).toBeVisible();
    await expect(employee.page.getByRole('link', { name: 'Anita Break' })).toBeVisible();
    await employee.page.goto('/people');
    await expect(
      employee.page.getByRole('row').filter({ hasText: 'Tim Sheet' }).locator('td').first(),
    ).toHaveText('');
    await employee.page.setViewportSize({ width: 390, height: 844 });
    await fits(employee.page);
    await employee.page.screenshot({
      path: testInfo.outputPath('h06-structure-390.png'),
      fullPage: true,
    });
    await employee.page.setViewportSize({ width: 1280, height: 844 });
    await employee.page.screenshot({
      path: testInfo.outputPath('h06-structure-1280.png'),
      fullPage: true,
    });
  } finally {
    await employee.context.close();
  }

  const manager = await signInAs(browser, app, 'linemanager');
  try {
    await manager.page.goto('/people');
    for (const name of ['Anita Break', 'Tim Sheet']) {
      const row = manager.page.getByRole('row').filter({ hasText: name });
      await expect(row.locator('td').first()).not.toHaveText('');
      await expect(row.getByText(/Active|Onboarding|Suspended/)).toBeVisible();
    }
    await manager.page.getByRole('link', { name: 'Anita Break' }).click();
    await expect(manager.page.getByRole('link', { name: 'Employment' })).toBeVisible();
    await expect(manager.page.getByRole('link', { name: 'Personal' })).toHaveCount(0);
  } finally {
    await manager.context.close();
  }
});
