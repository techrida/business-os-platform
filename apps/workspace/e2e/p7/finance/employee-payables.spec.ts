import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

test('B1 Finance opens Employee payables; other roles do not see the tab', async ({
  browser,
  baseURL,
}) => {
  const finance = await signInAs(browser, baseURL ?? 'https://app.localhost', 'finance');
  const sales = await signInAs(browser, baseURL ?? 'https://app.localhost', 'sales');
  try {
    await finance.page.goto('/payables/employees');
    await expect(
      finance.page.getByRole('heading', { level: 1, name: 'Employee payables' }),
    ).toBeVisible();
    await expect(
      finance.page
        .getByRole('table', { name: 'Employee payables' })
        .or(finance.page.getByText('Nothing waiting for payment.', { exact: true })),
    ).toBeVisible();

    await finance.page.setViewportSize({ width: 390, height: 844 });
    await fits(finance.page);

    await sales.page.goto('/payables/employees');
    await expect(
      sales.page.getByRole('link', { name: 'Employee payouts', exact: true }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([finance.context.close(), sales.context.close()]);
  }
});
