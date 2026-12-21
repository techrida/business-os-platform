import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

const shortSha = (process.env.GITHUB_SHA ?? 'local').slice(0, 7);

test('the founder opens delivery orders and starts one from a confirmed sales order', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, appBase, 'founder');
  const { page } = founder;
  try {
    await page.goto('/inventory/deliveries');
    await expect(page.getByRole('heading', { level: 1, name: 'Delivery orders' })).toBeVisible();
    await expect(
      page
        .getByRole('table', { name: 'Delivery orders' })
        .or(page.getByText('No delivery orders yet')),
    ).toBeVisible();

    await page.goto('/inventory/deliveries/new');
    await expect(page.getByLabel('Sales order')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();

    await page.goto('/sales-orders?status=confirmed');
    const orderLink = page.getByRole('link', { name: /^SO-/ }).first();
    await expect(orderLink).toBeVisible();
    await orderLink.click();
    const panel = page.getByRole('region', { name: 'Deliveries' });
    await expect(panel).toBeVisible();
    await panel.getByRole('link', { name: 'Create delivery order' }).click();
    await expect(page).toHaveURL(/\/inventory\/deliveries\/new\?salesOrderId=/);
    await expect(page.getByRole('heading', { level: 1, name: 'New delivery order' })).toBeVisible();
    await expect(
      page
        .getByRole('table', { name: 'Lines to deliver' })
        .or(page.getByText('Every line of this order is already planned')),
    ).toBeVisible();
    const newOrderUrl = page.url();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/inventory/deliveries');
    await fits(page);
    await page.goto(newOrderUrl);
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto('/inventory/deliveries');
    await captureBoth(page, `s28-deliveries-${shortSha}`);
    await page.goto(newOrderUrl);
    await captureBoth(page, `s28-new-delivery-${shortSha}`);
  } finally {
    await founder.context.close();
  }
});
