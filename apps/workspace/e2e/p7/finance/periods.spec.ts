import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('finance creates a fiscal year and sets the late date rule', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, app, 'finance');
  try {
    const { page } = finance;
    await page.goto('/accounting/periods');
    await expect(page.getByRole('heading', { level: 1, name: 'Periods' })).toBeVisible();

    const empty = page.getByRole('heading', {
      name: 'No fiscal year yet. Create the first one to date documents into periods.',
    });
    const firstTable = page.getByRole('table').first();
    await expect(empty.or(firstTable)).toBeVisible();

    if (await empty.isVisible()) {
      await page.getByRole('button', { name: 'Create next fiscal year', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
      await expect(firstTable).toBeVisible();
    }

    const newestRows = page.getByRole('table').first().locator('tbody tr');
    await expect(newestRows).toHaveCount(12);
    await expect(newestRows.filter({ has: page.getByText('Open', { exact: true }) })).toHaveCount(
      12,
    );

    await captureBoth(page, 'f05-fiscal-periods');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);

    await page.goto('/settings/books-defaults');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Chart and periods defaults' }),
    ).toBeVisible();
    const movePolicy = page.getByRole('radio', {
      name: 'Move it to the first day of the earliest open month',
      exact: true,
    });
    const refusePolicy = page.getByRole('radio', {
      name: 'Refuse it, and ask for a date in an open month',
      exact: true,
    });
    const originalPolicy = (await movePolicy.isChecked()) ? movePolicy : refusePolicy;
    const policyForm = page.locator('form').filter({ has: refusePolicy });
    await page
      .getByRole('radio', { name: 'Refuse it, and ask for a date in an open month', exact: true })
      .click();
    await policyForm.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();

    if (!(await originalPolicy.isChecked())) {
      await originalPolicy.click();
      await policyForm.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    }
  } finally {
    await finance.context.close();
  }

  const sales = await signInAs(browser, app, 'sales');
  try {
    await expect(sales.page.getByRole('link', { name: 'Period close', exact: true })).toHaveCount(
      0,
    );
  } finally {
    await sales.context.close();
  }
});
