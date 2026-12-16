import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { fits } from '../../helpers/p5-project';

test('finance reads and exports valuation, and warehouse sees the Store desk', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const app = baseURL ?? 'https://app.localhost';
  const finance = await signInAs(browser, app, 'finance');
  let warehouse: Awaited<ReturnType<typeof signInAs>> | undefined;
  try {
    await finance.page.goto('/inventory/reports');
    await expect(
      finance.page.getByRole('heading', { level: 1, name: 'Inventory reports' }),
    ).toBeVisible();
    await finance.page.getByRole('link', { name: 'Stock valuation', exact: true }).click();
    await expect(
      finance.page.getByRole('heading', { level: 1, name: 'Stock valuation' }),
    ).toBeVisible();
    await expect(
      finance.page.getByRole('table', { name: 'Stock valuation' }).or(
        finance.page.getByRole('heading', {
          level: 3,
          name: 'Nothing to show for these filters.',
        }),
      ),
    ).toBeVisible();

    const exportLink = finance.page.getByRole('link', { name: 'Export CSV', exact: true });
    const href = await exportLink.getAttribute('href');
    if (href === null) throw new Error('The Export CSV link has no href');
    const csv = await finance.page.request.get(href);
    expect(csv.status()).toBe(200);
    expect(csv.headers()['content-type']).toContain('text/csv');
    expect(await csv.text()).toContain('"Item"');

    warehouse = await signInAs(browser, app, 'warehouse');
    await warehouse.page.goto('/');
    const desk = warehouse.page.getByRole('region', { name: 'Store desk' });
    await expect(
      warehouse.page.getByRole('heading', { level: 2, name: 'Store desk' }),
    ).toBeVisible();
    await expect(desk.getByText('Counts due', { exact: true })).toBeVisible();
    await warehouse.page.goto('/inventory/movements');
    await expect(
      warehouse.page.getByRole('link', { name: 'Export CSV', exact: true }),
    ).toBeVisible();
    await warehouse.page.goto('/');
    await warehouse.page.setViewportSize({ width: 390, height: 844 });
    await desk.scrollIntoViewIfNeeded();
    await expect(desk).toBeInViewport();
    await fits(warehouse.page);
  } finally {
    await warehouse?.context.close();
    await finance.context.close();
  }
});
