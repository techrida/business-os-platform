// Inventory > Stock > Serials and batches against the real stack (unit S24). The QA stack holds no serial unit until
// S26 posts receipts, so the empty states count as a pass; S26's spec opens a unit page.
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const PATH = '/inventory/serials';
const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

test('the warehouse person opens Serials and batches and both views', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const app = baseURL ?? 'https://app.localhost';
  const { page } = await signInAs(browser, app, 'warehouse');

  await test.step('the serial view', async () => {
    await page.goto(PATH);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Serials and batches' }),
    ).toBeVisible();
    const views = page.getByRole('navigation', { name: 'Serials and batches views' });
    await expect(views.getByRole('link', { name: 'Serials', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(
      page
        .getByRole('table', { name: 'Serial numbers' })
        .or(page.getByRole('heading', { name: 'No serial numbers yet' })),
    ).toBeVisible();
  });

  await test.step('filter by status', async () => {
    await page.getByRole('button', { name: /Status/ }).click();
    await page.getByRole('option', { name: 'In stock', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/[?&]status=in_stock/);
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    await captureBoth(page, `s24-serials-${shortSha}`);
  });

  await test.step('the batch view', async () => {
    await page
      .getByRole('navigation', { name: 'Serials and batches views' })
      .getByRole('link', { name: 'Batches', exact: true })
      .click();
    await expect(page).toHaveURL(/[?&]view=batches/);
    await expect(
      page
        .getByRole('table', { name: 'Batches' })
        .or(page.getByRole('heading', { name: 'No batches yet' })),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    await captureBoth(page, `s24-batches-${shortSha}`);
  });
});
