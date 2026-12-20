import { expect, test, type Page } from '@playwright/test';

import { signInAs, type Signed } from '../helpers/memo-flow';
import { createPartyViaUi, uniquePan } from '../helpers/parties';

/**
 * Q-5/Q-6 readiness warnings on the organization pages: a missing address blocks tax invoices and verification,
 * and a missing domestic PAN/VAT blocks the same actions. Each page reads the API's readiness matrix, so the
 * customer, vendor and party screens agree with the action gates.
 */

const WARNING_TITLE = 'Some actions are blocked until this profile is complete';
const ADDRESS_INVOICE = 'Add the party address (street and city) before issuing a tax invoice';
const PAN_INVOICE =
  'A domestic buyer needs a 9-digit PAN or VAT number before issuing a tax invoice';
const ADDRESS_VERIFY = 'Add the party address (street and city) before verification';
const PAN_VERIFY = 'A domestic party needs a 9-digit PAN or VAT number before verification';

const readinessWarning = (page: Page) =>
  page.getByRole('status').filter({ hasText: WARNING_TITLE });

test('the customer page warns about a missing address when no PAN is missing', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const opened: Signed[] = [];
  const name = `Readiness Customer ${Date.now()}`;
  try {
    const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
    opened.push(founder);
    const { page } = founder;

    await page.goto('/customers/new');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Organization legal name').fill(name);
    await page.getByLabel('PAN or VAT number').fill(uniquePan());
    await page.getByLabel('Full name').fill('Readiness Contact');
    await page
      .getByLabel('Email 1 address', { exact: true })
      .fill(`readiness.${Date.now()}@example.test`);
    await page.getByRole('button', { name: 'Create Organization', exact: true }).click();
    await expect(page).toHaveURL(/\/customers\/[0-9a-f-]{36}(?:\?created=1)?$/);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();

    const warning = readinessWarning(page);
    await expect(warning).toBeVisible();
    await expect(warning.getByText(ADDRESS_INVOICE, { exact: true })).toBeVisible();
    await expect(warning.getByText(ADDRESS_VERIFY, { exact: true })).toBeVisible();
    await expect(warning.getByText(PAN_INVOICE, { exact: true })).toHaveCount(0);
    await expect(warning.getByText(PAN_VERIFY, { exact: true })).toHaveCount(0);
    await expect(warning.getByRole('link', { name: 'Edit details' })).toHaveAttribute(
      'href',
      /\/customers\/[0-9a-f-]{36}\/edit$/,
    );
  } finally {
    await Promise.all(opened.map(({ context }) => context.close()));
  }
});

test('the vendor page warns about a missing domestic PAN/VAT when its address is filled', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const opened: Signed[] = [];
  const name = `Readiness Vendor ${Date.now()}`;
  try {
    const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
    opened.push(founder);
    const { page } = founder;

    await page.goto('/vendors/new');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Legal name').fill(name);
    await page.getByLabel('Contact name', { exact: true }).fill('Vendor Contact');
    await page.getByLabel('Address', { exact: true }).fill('Teku Road 4');
    await page.getByLabel('City', { exact: true }).fill('Kathmandu');
    // A draft vendor may have no PAN; the Q-5 readiness gate blocks verification until one is given.
    await page.getByRole('button', { name: 'Add vendor', exact: true }).click();
    await expect(page).toHaveURL(/\/vendors\/[0-9a-f-]{36}\?created=1/);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();

    const warning = readinessWarning(page);
    await expect(warning).toBeVisible();
    await expect(warning.getByText(PAN_VERIFY, { exact: true })).toBeVisible();
    await expect(warning.getByText(PAN_INVOICE, { exact: true })).toBeVisible();
    await expect(warning.getByText(ADDRESS_VERIFY, { exact: true })).toHaveCount(0);
    await expect(warning.getByText(ADDRESS_INVOICE, { exact: true })).toHaveCount(0);
  } finally {
    await Promise.all(opened.map(({ context }) => context.close()));
  }
});

test('the party page warns about both a missing address and a missing domestic PAN/VAT', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const opened: Signed[] = [];
  const name = `Readiness Party ${Date.now()}`;
  try {
    const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
    opened.push(founder);
    const { page } = founder;

    await createPartyViaUi(page, {
      legalName: name,
      roles: ['customer'],
      contactName: 'Party Contact',
    });
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();

    const warning = readinessWarning(page);
    await expect(warning).toBeVisible();
    await expect(warning.getByText(ADDRESS_INVOICE, { exact: true })).toBeVisible();
    await expect(warning.getByText(PAN_INVOICE, { exact: true })).toBeVisible();
    await expect(warning.getByText(ADDRESS_VERIFY, { exact: true })).toBeVisible();
    await expect(warning.getByText(PAN_VERIFY, { exact: true })).toBeVisible();
  } finally {
    await Promise.all(opened.map(({ context }) => context.close()));
  }
});
