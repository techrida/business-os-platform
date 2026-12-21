import { expect, test } from '@playwright/test';
import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

test('founder sees the tiles and the follow-ups card', async ({ browser, baseURL }) => {
  const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
  try {
    const { page } = founder;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/reports');
    const figures = page.getByRole('region', { name: 'Key figures' });
    for (const label of [
      'Open pipeline',
      'Invoiced this month',
      'Collected this month',
      'Overdue receivables',
      'Active projects',
    ])
      await expect(figures.getByText(label, { exact: true })).toBeVisible();
    // approval_aging is optional (C04); when registered its report and tile both appear.
    if (
      await page
        .getByRole('main')
        .getByRole('link', { name: 'Approvals waiting', exact: true })
        .count()
    )
      await expect(figures.getByText('Approvals waiting', { exact: true })).toBeVisible();
    await capture(page, 'c05-reports-1280');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await capture(page, 'c05-reports-390');
    await figures.getByRole('link').filter({ hasText: 'Overdue receivables' }).click();
    await expect(page).toHaveURL(/\/receivables\/aging$/);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'My follow-ups', exact: true })).toBeVisible();
    await fits(page);
    await capture(page, 'c05-overview-390');
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(page, 'c05-overview-1280');
  } finally {
    await founder.context.close();
  }
});
