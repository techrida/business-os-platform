import { expect, test, type Page } from '@playwright/test';

import { capture, fits } from '../../../../workspace/e2e/helpers/p5-project';

/**
 * The customer and vendor portal Home pages and the regrouped top bars (unit X-U05). Needs a running
 * portal and API with the QA fixtures. The QA job sets every variable; a missing one fails the run
 * instead of skipping it.
 *
 *   PORTAL_E2E_BASE_URL       e.g. http://localhost:3002
 *   PORTAL_E2E_STORAGE_STATE  path to a storage state of a signed-in customer user
 *   PORTAL_E2E_VENDOR_STATE   path to a storage state of a signed-in, approved vendor user
 */
function required(name: string): string {
  const v = process.env[name];
  if (!v)
    throw new Error(
      `${name} is not set: QA sets it (.github/qa/export-ids.sh:25-26, :80; .github/workflows/qa.yml:459)`,
    );
  return v;
}

const base = required('PORTAL_E2E_BASE_URL');
const WIDTHS = [1280, 390] as const;

async function fitAndCapture(
  page: Page,
  pages: readonly (readonly [string, string])[],
  who: string,
) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    for (const [path, name] of pages) {
      await page.goto(path);
      await fits(page);
      await capture(page, `x-u05-${who}-${name}`);
    }
  }
}

test.describe('customer portal home', () => {
  test.use({ storageState: required('PORTAL_E2E_STORAGE_STATE'), baseURL: base });

  test('the customer lands on Home with the to-do list and the regrouped bar', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: /^To do \(\d+\)$/ })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Customer portal', exact: true });
    for (const name of ['Home', 'Quotations', 'Projects', 'Billing']) {
      await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    }
    for (const name of ['Milestones', 'Invoices', 'Payments']) {
      await expect(nav.getByRole('link', { name, exact: true })).toHaveCount(0);
    }

    await nav.getByRole('link', { name: 'Billing', exact: true }).click();
    await expect(page).toHaveURL(/\/invoices$/);
    const tabs = page.getByRole('navigation', { name: 'Billing' });
    await expect(tabs.getByRole('link', { name: 'Invoices', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await tabs.getByRole('link', { name: 'Payments', exact: true }).click();
    await expect(page).toHaveURL(/\/payments$/);
    await expect(nav.getByRole('link', { name: 'Billing', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await page.goto('/quotations');
    await expect(page.getByRole('heading', { level: 1, name: 'Your quotations' })).toBeVisible();

    await fitAndCapture(
      page,
      [
        ['/', 'home'],
        ['/quotations', 'quotations'],
        ['/invoices', 'invoices'],
        ['/payments', 'payments'],
      ],
      'customer',
    );
  });
});

test.describe('vendor portal home', () => {
  test.use({ storageState: required('PORTAL_E2E_VENDOR_STATE'), baseURL: base });

  test('the approved vendor lands on Home and finds papers under Account', async ({ page }) => {
    await page.goto('/vendor');
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^To do \(/ })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Vendor portal', exact: true });
    await expect(nav.getByRole('link')).toHaveText([
      'Home',
      'RFQs',
      'Purchase orders',
      'Bills',
      'Deliveries',
      'Account',
    ]);

    await nav.getByRole('link', { name: 'Account', exact: true }).click();
    await expect(page).toHaveURL(/\/vendor\/account$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Onboarding checklist' })).toBeVisible();
    const tabs = page.getByRole('navigation', { name: 'Account', exact: true });
    await expect(tabs.getByRole('link', { name: 'Company papers', exact: true })).toBeVisible();
    await expect(tabs.getByRole('link', { name: 'Bank account', exact: true })).toBeVisible();

    await page.goto('/vendor/bank-account');
    await expect(nav.getByRole('link', { name: 'Account', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await fitAndCapture(
      page,
      [
        ['/vendor', 'home'],
        ['/vendor/account', 'account'],
      ],
      'vendor',
    );
  });
});
