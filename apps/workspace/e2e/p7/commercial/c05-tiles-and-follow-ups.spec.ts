// C05: a founder sees the executive tiles on the Reports hub, follows one to its report, and finds the
// "My follow-ups" card on the Overview. Hosted browser acceptance.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('founder sees the tiles and the follow-ups card', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, appBase, 'founder');
  try {
    const { page } = founder;

    await test.step('the hub opens with the founder’s key figures', async () => {
      await page.goto('/reports');
      await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
      const figures = page.getByRole('region', { name: 'Key figures' });
      for (const label of [
        'Open pipeline',
        'Invoiced this month',
        'Collected this month',
        'Overdue receivables',
        'Active projects',
      ]) {
        await expect(figures.getByText(label, { exact: true })).toBeVisible();
      }
      // C04 registers approval_aging: assert its tile only when the hub lists that report.
      const approvalCard = page
        .getByRole('main')
        .getByRole('link', { name: 'Approvals waiting', exact: true });
      if ((await approvalCard.count()) > 0) {
        await expect(figures.getByText('Approvals waiting', { exact: true })).toBeVisible();
      }
      await captureBoth(page, 'c05-reports-tiles');
    });

    await test.step('a tile opens its report', async () => {
      await page
        .getByRole('region', { name: 'Key figures' })
        .getByRole('link', { name: /Overdue receivables/ })
        .click();
      await expect(page).toHaveURL(/\/receivables\/aging$/);
    });

    await test.step('the Overview shows My follow-ups', async () => {
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 2, name: 'My follow-ups' })).toBeVisible();
      await captureBoth(page, 'c05-my-follow-ups');
    });

    await test.step('the Overview fits a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole('heading', { level: 2, name: 'My follow-ups' })).toBeVisible();
      await fits(page);
    });
  } finally {
    await founder.context.close();
  }
});
