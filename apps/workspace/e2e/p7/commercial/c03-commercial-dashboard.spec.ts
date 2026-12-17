// C03: the reports hub and the commercial dashboard. Management filters the dashboard and follows a bar to its list.
import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';
import { chooseOption, selectByLabel } from '../../helpers/select';

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Main', exact: true });
/** Opens a sidebar group when its list is closed (collapsed groups hide their links). */
async function openGroup(page: Page, name: string) {
  const heading = sidebar(page).getByRole('button', { name, exact: true });
  if ((await heading.getAttribute('aria-expanded')) !== 'true') await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
}
const section = (page: Page, name: string) =>
  page
    .locator('section')
    .filter({ has: page.getByRole('heading', { level: 2, name, exact: true }) });

test('management opens the commercial dashboard, filters it and follows a bar', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, appBase, 'founder');
  try {
    const { page } = founder;

    await test.step('the hub lists the dashboard and links Lost deals; the sidebar no longer does', async () => {
      await page.goto('/reports');
      await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
      const main = page.getByRole('main');
      await expect(
        main.getByRole('link', { name: 'Commercial dashboard', exact: true }),
      ).toBeVisible();
      await expect(main.getByRole('link', { name: 'Lost deals', exact: true })).toBeVisible();
      await openGroup(page, 'Insights');
      await expect(sidebar(page).getByRole('link', { name: 'Reports', exact: true })).toBeVisible();
      await expect(
        sidebar(page).getByRole('link', { name: 'Lost deals', exact: true }),
      ).toHaveCount(0);
      await capture(page, 'c03-reports-hub');
    });

    await test.step('the dashboard shows both sections with their definitions', async () => {
      await page
        .getByRole('main')
        .getByRole('link', { name: 'Commercial dashboard', exact: true })
        .click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Commercial dashboard' }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { level: 2, name: 'Pipeline', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { level: 2, name: 'Quotations', exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'What this shows', exact: true })).toHaveCount(
        4,
      );
    });

    await test.step('filters and groupings live in the address', async () => {
      await chooseOption(selectByLabel(page, 'Currency'), 'NPR');
      await expect(page).toHaveURL(/[?&]currency=NPR(&|$)/);
      await section(page, 'Pipeline').getByRole('link', { name: 'By owner', exact: true }).click();
      await expect(page).toHaveURL(/[?&]pipelineBy=owner(&|$)/);
      await capture(page, 'c03-commercial-dashboard');
    });

    await test.step('a linked cell opens the filtered deal list', async () => {
      const dashboard = page.url();
      await section(page, 'Pipeline').getByRole('table').first().getByRole('link').first().click();
      await expect(page).toHaveURL(/\/opportunities\?/);
      await page.goto(dashboard);
    });

    await test.step('the dashboard fits a phone', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(
        page.getByRole('heading', { level: 1, name: 'Commercial dashboard' }),
      ).toBeVisible();
      await capture(page, 'c03-commercial-dashboard-390');
      await fits(page);
    });
  } finally {
    await founder.context.close();
  }
});
