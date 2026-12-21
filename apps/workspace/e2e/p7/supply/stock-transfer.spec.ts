import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

test('the warehouse person opens transfers and the new transfer form', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, appBase, 'founder');
  const { page } = founder;
  try {
    await page.goto('/inventory/transfers');
    await expect(page.getByRole('heading', { level: 1, name: 'Transfers' })).toBeVisible();
    await expect(
      page.getByRole('table', { name: 'Transfers' }).or(page.getByText('No transfers yet')),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    await captureBoth(page, `s31-transfers-${shortSha}`);

    await page.goto('/inventory/transfers/new');
    await expect(page.getByRole('heading', { level: 1, name: 'New transfer' })).toBeVisible();
    await expect(page.getByLabel('From warehouse')).toBeVisible();
    await expect(page.getByLabel('To warehouse')).toBeVisible();
    await page.getByRole('button', { name: 'Add line' }).click();
    await expect(page.getByText('Line 2', { exact: true })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
    await expect(page.getByRole('button', { name: 'Dispatch', exact: true })).toBeInViewport();
    await page.setViewportSize({ width: 1280, height: 844 });
    await captureBoth(page, `s31-new-transfer-${shortSha}`);
  } finally {
    await founder.context.close();
  }
});
