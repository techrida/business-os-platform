// Overview against the real stack: the Founder sees the "Finish setting up" card with the ten steps in order,
// each linking to its settings page, and the card fits a phone width (X-U06).
import { expect, test } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

const STEPS = [
  ['Company profile and logo', '/settings/company'],
  ['Currencies and exchange rates', '/settings/currencies'],
  ['Tax codes', '/settings/tax'],
  ['Document numbering', '/settings/numbering'],
  ['Departments', '/settings/departments'],
  ['Approval workflows', '/settings/workflows'],
  ['Chart of accounts', '/accounting/accounts'],
  ['Opening balances', '/accounting/opening'],
  ['Holidays and leave types', '/settings/people/calendar'],
  ['Warehouses', '/settings/inventory/warehouses'],
] as const;

test('the Founder sees what is left to set up', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const { context, page } = await signInAs(browser, baseURL!, 'founder');
  try {
    await page.goto('/');
    const card = page.getByRole('region', { name: 'Finish setting up' });
    await expect(card).toBeVisible();
    for (const [name, href] of STEPS) {
      await expect(card.getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
    }
    await expect(card.getByText('of 10 steps done.')).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 844 });
    await capture(page, 'x-u06-finish-setup');
    await page.setViewportSize({ width: 390, height: 900 });
    await fits(page);
    await capture(page, 'x-u06-finish-setup');

    await card.getByRole('link', { name: 'Tax codes' }).click();
    await expect(page).toHaveURL(/\/settings\/tax$/);
  } finally {
    await context.close();
  }
});
