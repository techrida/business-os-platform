// X-U02: the regrouped sidebar (collapsible groups, new names) and the hub pages with URL tabs.
import { expect, test, type Page } from '@playwright/test';

import { signInAs } from '../../helpers/memo-flow';
import { capture, fits } from '../../helpers/p5-project';

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Main', exact: true });

/** Opens a sidebar group when its list is closed. */
async function openGroup(page: Page, name: string) {
  const heading = sidebar(page).getByRole('button', { name, exact: true });
  if ((await heading.getAttribute('aria-expanded')) !== 'true') await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
}

test('the sidebar has collapsible groups with the new names', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, appBase, 'founder');
  try {
    const { page } = founder;
    await page.goto('/inbox');
    const nav = sidebar(page);

    // 1. The eleven groups (People appears once a People page ships).
    await expect(nav.getByRole('button', { name: 'Work', exact: true })).toBeVisible();
    expect(
      (await nav.getByRole('button').allTextContents()).filter((label) => label !== 'People'),
    ).toEqual([
      'Overview',
      'Work',
      'CRM',
      'Sales',
      'Purchasing',
      'Inventory',
      'Projects',
      'Finance',
      'Insights',
      'System',
    ]);

    // 2. A first visit opens only the current page's group (Work on /inbox).
    await expect(nav.getByRole('button', { name: 'Work', exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(nav.getByRole('button', { name: 'Overview', exact: true })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const crm = nav.getByRole('button', { name: 'CRM', exact: true });
    await expect(crm).toHaveAttribute('aria-expanded', 'false');
    const customers = nav.getByRole('link', { name: 'Customers', exact: true });
    await expect(customers).toBeHidden();
    await expect(nav.getByRole('link', { name: 'Timesheets', exact: true })).toBeVisible();

    // 3. Opening a group is remembered across a reload; pressing it again closes it.
    await crm.click();
    await expect(customers).toBeVisible();
    await page.reload();
    await expect(customers).toBeVisible();
    await crm.click();
    await expect(customers).toBeHidden();

    // 4. The search box still finds a page in a closed group.
    const search = page.getByRole('searchbox', { name: 'Search', exact: true });
    await search.fill('RFQs');
    await expect(nav.getByRole('link', { name: 'RFQs', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'RFQs', exact: true })).toHaveAttribute(
      'href',
      '/procurement/rfqs',
    );
    await search.fill('');

    // 5. Purchasing holds the bills hub; Bill inbox is a tab, not an entry; RFQs is renamed.
    await nav.getByRole('button', { name: 'Purchasing', exact: true }).click();
    for (const name of ['Purchase requests', 'RFQs', 'Purchase orders', 'Bills', 'Vendors']) {
      await expect(nav.getByRole('link', { name, exact: true }), name).toBeVisible();
    }
    await expect(nav.getByRole('link', { name: 'Bill inbox' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Requests for quotation' })).toHaveCount(0);

    // 6. Receiving moved to Inventory; Finance holds Payments and Tax.
    await nav.getByRole('button', { name: 'Inventory', exact: true }).click();
    await expect(nav.getByRole('link', { name: 'Receiving', exact: true })).toHaveAttribute(
      'href',
      '/procurement/receipts',
    );
    await nav.getByRole('button', { name: 'Finance', exact: true }).click();
    await expect(nav.getByRole('link', { name: 'Payments', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Tax', exact: true })).toBeVisible();

    // 7. The group of the current page is open and its entry is marked.
    await page.goto('/customers');
    await expect(nav.getByRole('button', { name: 'CRM', exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(nav.getByRole('link', { name: 'Customers', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // 8. Evidence at 1280 and in the 390 drawer.
    await page.setViewportSize({ width: 1280, height: 844 });
    await capture(page, 'x-u02-sidebar');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Open menu' }).click();
    await capture(page, 'x-u02-sidebar');
  } finally {
    await founder.context.close();
  }
});

test('hub pages show their tabs and the verification tabs list cases', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const appBase = baseURL ?? 'https://app.localhost';
  const founder = await signInAs(browser, appBase, 'founder');
  try {
    const { page } = founder;
    const nav = sidebar(page);
    const h1 = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
    const tabs = (label: string) => page.getByRole('navigation', { name: label, exact: true });

    // 1. Bills hub: the Bill inbox tab is current and the sidebar marks Bills.
    await page.goto('/payables/inbox');
    const billTabs = tabs('Bill inbox');
    await expect(billTabs.getByRole('link', { name: 'Bill inbox', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(billTabs.getByRole('link', { name: 'Bills', exact: true })).toBeVisible();
    await openGroup(page, 'Purchasing');
    await expect(nav.getByRole('link', { name: 'Bills', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await billTabs.getByRole('link', { name: 'Bills', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/payables/bills');
    await expect(h1('Bills')).toBeVisible();

    // 2. Tax hub.
    await page.goto('/invoices/vat-register');
    const taxTabs = tabs('Sales VAT register');
    await expect(taxTabs.getByRole('link', { name: 'Sales VAT', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await taxTabs.getByRole('link', { name: 'Purchase VAT', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/payables/vat-register');
    await expect(h1('Purchase VAT register')).toBeVisible();

    // 3. Payments hub.
    await page.goto('/payments');
    const payTabs = tabs('Payments');
    await expect(
      payTabs.getByRole('link', { name: 'Customer receipts', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(
      payTabs.getByRole('link', { name: 'Payment requests', exact: true }),
    ).toBeVisible();

    // 4. Customers hub: the Verification tab lists customer cases.
    await page.goto('/customers');
    await tabs('Customers').getByRole('link', { name: 'Verification', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/customers/verification');
    await expect(h1('Verification')).toBeVisible();
    await expect(
      page
        .getByRole('table', { name: 'Verification cases' })
        .or(page.getByText('Nothing is waiting for review.')),
    ).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Customers', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // 5. Vendors hub.
    await page.goto('/vendors/verification?status=all');
    await expect(h1('Verification')).toBeVisible();
    await expect(
      tabs('Verification').getByRole('link', { name: 'Vendors', exact: true }),
    ).toHaveAttribute('href', '/vendors');

    // 6. The old address still works.
    await page.goto('/verification');
    await expect(h1('Verification')).toBeVisible();

    // 7. No sideways scroll at 390; evidence at 390 and 1280.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/customers/verification');
    await expect(h1('Verification')).toBeVisible();
    await fits(page);
    await capture(page, 'x-u02-customer-verification');
    await page.goto('/vendors/verification');
    await expect(h1('Verification')).toBeVisible();
    await fits(page);
    await capture(page, 'x-u02-vendor-verification');
    await page.goto('/payments');
    await expect(h1('Payments')).toBeVisible();
    await fits(page);
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto('/customers/verification');
    await capture(page, 'x-u02-customer-verification');
    await page.goto('/vendors/verification');
    await capture(page, 'x-u02-vendor-verification');
  } finally {
    await founder.context.close();
  }
});
