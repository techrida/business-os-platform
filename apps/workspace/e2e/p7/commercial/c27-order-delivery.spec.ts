// The sales order page on a compiled build after the delivery-release rule moved into the delivery gate (P7 C27):
// the QA fixture's order renders its heading and billing schedule, and fits a phone. The credit-terms sentence itself
// is proven by the unit test of releasedText (no seeded order is on credit terms).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { captureBoth, fits } from '../../helpers/p5-project';

test('the sales order page shows its schedule and fits a phone', async ({ browser, baseURL }) => {
  const path = resolve(process.env.BOS_E2E_P5_FIXTURE_IDS ?? '../../.dev/p5-fixture-ids.json');
  const { orderId } = JSON.parse(readFileSync(path, 'utf8')) as { orderId?: string };
  expect(orderId, 'orderId in the p5 fixture ids file').toBeTruthy();
  const { context, page } = await signInAs(browser, baseURL!, 'accountant');
  try {
    await page.goto(`/sales-orders/${orderId}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^SO-/);
    await expect(page.getByRole('table', { name: 'Billing schedule' })).toBeVisible();
    const sha = (process.env.BOS_E2E_COMMIT ?? 'local').slice(0, 7);
    await captureBoth(page, `c27-order-delivery-${sha}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page);
  } finally {
    await context.close();
  }
});
