// Procurement reports against the real stack (unit S12): the procurement persona opens the reports hub, opens the
// Open commitments register, exports it through the page's own CSV link, and sees the Buying desk card at phone
// width. The QA stack may hold no purchase order, so the register's stated empty state passes as well as a table.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

test('procurement opens a report, exports it and sees the Buying desk', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const { context, page } = await signInAs(browser, app, 'procurement');
  try {
    await test.step('open the reports hub', async () => {
      await page.goto('/procurement/reports');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Procurement reports' }),
      ).toBeVisible();
      // The hub is the nine report links and nothing else; the register opened below is one.
      const hub = page.getByRole('main');
      await expect(hub.getByRole('link')).toHaveCount(9);
      await expect(hub.getByRole('link', { name: 'Open commitments', exact: true })).toBeVisible();
    });

    await test.step('open Open commitments and export it', async () => {
      await page.getByRole('link', { name: 'Open commitments', exact: true }).click();
      await expect(page).toHaveURL(/\/procurement\/reports\/open-commitments(\?|$)/);
      // The breadcrumb repeats the report's name, so the page's own h1 is the unambiguous anchor.
      await expect(
        page.getByRole('heading', { level: 1, name: 'Open commitments' }),
      ).toBeVisible();
      // Rows, or the report's stated empty state: both mean the report answered instead of failing.
      await expect(
        page
          .getByRole('table', { name: 'Open commitments' })
          .or(page.getByRole('heading', { level: 3, name: 'Nothing to show for these filters.' })),
      ).toBeVisible();

      const exportLink = page.getByRole('link', { name: 'Export CSV', exact: true });
      const href = await exportLink.getAttribute('href');
      if (href === null) throw new Error('The Export CSV link has no href');
      const csv = await page.request.get(href);
      expect(csv.status()).toBe(200);
      expect(csv.headers()['content-type']).toContain('text/csv');
      expect(csv.headers()['content-disposition']).toContain('open-commitments.csv');
      expect(await csv.text()).toContain('"Purchase order"');
    });

    await test.step('see the Buying desk card on the Overview', async () => {
      await page.goto('/');
      const desk = page.getByRole('region', { name: 'Buying desk' });
      await expect(page.getByRole('heading', { level: 2, name: 'Buying desk' })).toBeVisible();
      await expect(desk.getByText('Orders awaiting receipt', { exact: true })).toBeVisible();
      // The card's link appears because this persona holds procurement.report.read.
      await expect(
        desk.getByRole('link', { name: 'Procurement reports', exact: true }),
      ).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await desk.scrollIntoViewIfNeeded();
      await expect(desk).toBeInViewport();
      await fits(page);
    });
  } finally {
    await context.close();
  }
});
