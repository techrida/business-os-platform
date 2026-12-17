import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('a manager sees the team leave month', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const manager = await signInAs(browser, app, 'linemanager');
  const employee = await signInAs(browser, app, 'employee');
  try {
    const { page } = manager;
    await page.goto('/leave');
    const tab = page.getByRole('link', { name: 'Team calendar' });
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(page).toHaveURL(/\/leave\/team$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Leave' })).toBeVisible();
    const grid = page.getByRole('region', { name: /^Team leave,/ });
    await expect(grid).toBeVisible();
    const initialMonth = await grid.getAttribute('aria-label');
    const table = page.getByRole('table', { name: 'Leave of your team this month' });
    await expect(table.getByRole('row').filter({ hasText: 'Anita Break' })).toBeVisible();
    await expect(table.getByRole('row').filter({ hasText: 'Tim Sheet' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await captureBoth(page, `h13-team-leave-${process.env.GITHUB_SHA?.slice(0, 7) ?? 'local'}`);

    await page.getByRole('link', { name: 'Next month' }).click();
    await expect(page).toHaveURL(/\/leave\/team\?month=/);
    await expect(grid).not.toHaveAttribute('aria-label', initialMonth ?? '');

    // `(app)/loading.tsx` streams HTTP 200 headers before `TeamLeavePage` calls `notFound()`, so verify the
    // rendered not-found boundary and that no team leave table is exposed.
    await employee.page.goto('/leave/team');
    await expect(
      employee.page.getByRole('heading', { name: 'Page not found', exact: true }),
    ).toBeVisible();
    await expect(
      employee.page.getByText('This address does not exist, or you no longer have access to it.'),
    ).toBeVisible();
    await expect(
      employee.page.getByRole('table', { name: 'Leave of your team this month' }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([manager.context.close(), employee.context.close()]);
  }
});
