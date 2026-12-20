import { expect, test } from '@playwright/test';

import { signInAs, type Signed } from '../helpers/memo-flow';
import { createPartyViaUi, openParty, panelByTitle, uniquePan } from '../helpers/parties';
import { chooseOption, selectByLabel } from '../helpers/select';

/**
 * The shared `/parties` directory and the canonical `/parties/[id]` organization page against the real stack:
 * the role filter (customer, vendor, partner), the Incomplete filter and badge, and the canonical organization
 * fields, roles and shared contacts one party page shows.
 */

test('the parties directory filters by role and incomplete details, and the party page shows its organization', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const opened: Signed[] = [];
  const stamp = Date.now();
  const customerName = `Alpha Customer ${stamp}`;
  const vendorName = `Beta Vendor ${stamp}`;
  const partnerName = `Gamma Partner ${stamp}`;
  const gammaEmail = `gita.${stamp}@example.test`;
  const gammaPan = uniquePan();
  try {
    const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
    opened.push(founder);
    const { page } = founder;
    let gammaId = '';

    await test.step('create a complete customer, an incomplete vendor and a complete customer-partner party', async () => {
      await createPartyViaUi(page, {
        legalName: customerName,
        roles: ['customer'],
        contactName: 'Asha Contact',
        email: `asha.${stamp}@example.test`,
        phone: '+9779812345678',
        panVatNo: uniquePan(),
        addressLine: '12 Lakeside',
        addressCity: 'Pokhara',
      });
      await expect(page.getByRole('heading', { level: 1, name: customerName })).toBeVisible();
      await expect(page.getByText('Party created.')).toBeVisible();

      // Draft/quick-create leaves the optional details blank: the party is valid and the list marks it Incomplete.
      await createPartyViaUi(page, {
        legalName: vendorName,
        roles: ['vendor'],
        contactName: 'Bikash Contact',
      });

      gammaId = await createPartyViaUi(page, {
        legalName: partnerName,
        roles: ['customer', 'partner'],
        contactName: 'Gita Contact',
        email: gammaEmail,
        phone: '+9779812345679',
        panVatNo: gammaPan,
        addressLine: '12 Lakeside',
        addressCity: 'Pokhara',
        website: `https://gamma-${stamp}.example.test`,
        industry: 'Consulting',
        kind: 'proprietor',
        vatRegistered: true,
      });
      await expect(page.getByRole('heading', { level: 1, name: partnerName })).toBeVisible();
    });

    await test.step('the canonical party page shows party fields, roles and shared contacts', async () => {
      await openParty(page, gammaId, partnerName);

      const org = panelByTitle(page, 'Organization');
      await expect(org).toBeVisible();
      const fact = (label: string) => org.locator('dl > div').filter({ hasText: label });
      await expect(fact('Party code')).toContainText(/PTY-/);
      await expect(fact('Legal name')).toContainText(partnerName);
      await expect(fact('PAN/VAT')).toContainText(gammaPan);
      await expect(fact('Legal form')).toContainText('Proprietor');
      await expect(fact('VAT registered')).toContainText('Yes');
      await expect(fact('Industry')).toContainText('Consulting');
      await expect(fact('Address')).toContainText('12 Lakeside, Pokhara, Nepal');
      await expect(fact('Website')).toContainText(`gamma-${stamp}.example.test`);
      await expect(fact('Default currency')).toContainText('NPR');

      const roles = panelByTitle(page, 'Roles');
      await expect(roles.getByText('Customer', { exact: true })).toBeVisible();
      await expect(roles.getByText('Partner', { exact: true })).toBeVisible();

      const contacts = panelByTitle(page, 'Contacts');
      await expect(contacts.getByText('Gita Contact', { exact: true })).toBeVisible();
      await expect(contacts.getByRole('link', { name: gammaEmail, exact: true })).toBeVisible();
      await expect(contacts.getByText('Main contact', { exact: true })).toBeVisible();
      await expect(contacts.locator('a[href="tel:+9779812345679"]')).toBeVisible();
    });

    await page.goto(`/parties?q=${encodeURIComponent(String(stamp))}`);
    const table = page.getByRole('table', { name: 'Parties' });

    await test.step('the role filter limits the list and keeps a multi-role party under each role', async () => {
      await expect(page.getByRole('heading', { level: 1, name: 'Parties' })).toBeVisible();
      await expect(table.getByRole('link', { name: customerName, exact: true })).toBeVisible();
      await expect(table.getByRole('link', { name: vendorName, exact: true })).toBeVisible();
      await expect(table.getByRole('link', { name: partnerName, exact: true })).toBeVisible();

      await chooseOption(selectByLabel(page, 'Role'), 'customer');
      await expect(page).toHaveURL((url) => url.searchParams.get('role') === 'customer');
      await expect(table.getByRole('link', { name: customerName, exact: true })).toBeVisible();
      await expect(table.getByRole('link', { name: partnerName, exact: true })).toBeVisible();
      await expect(table.getByRole('link', { name: vendorName, exact: true })).toHaveCount(0);

      await chooseOption(selectByLabel(page, 'Role'), 'vendor');
      await expect(page).toHaveURL((url) => url.searchParams.get('role') === 'vendor');
      await expect(table.getByRole('link', { name: vendorName, exact: true })).toBeVisible();
      await expect(table.getByRole('link', { name: customerName, exact: true })).toHaveCount(0);
      await expect(table.getByRole('link', { name: partnerName, exact: true })).toHaveCount(0);

      await chooseOption(selectByLabel(page, 'Role'), 'partner');
      await expect(page).toHaveURL((url) => url.searchParams.get('role') === 'partner');
      await expect(table.getByRole('link', { name: partnerName, exact: true })).toBeVisible();
      await expect(table.getByRole('link', { name: customerName, exact: true })).toHaveCount(0);
      await expect(table.getByRole('link', { name: vendorName, exact: true })).toHaveCount(0);
    });

    await test.step('the Incomplete filter shows only the party missing its core details, with its badge', async () => {
      await page.goto(`/parties?q=${encodeURIComponent(String(stamp))}`);
      const incomplete = page.getByRole('checkbox', { name: 'Incomplete only', exact: true });
      await incomplete.click();
      await expect(page).toHaveURL((url) => url.searchParams.get('incomplete') === 'true');

      await expect(table.getByRole('link', { name: vendorName, exact: true })).toBeVisible();
      await expect(table.getByRole('link', { name: customerName, exact: true })).toHaveCount(0);
      await expect(table.getByRole('link', { name: partnerName, exact: true })).toHaveCount(0);
      await expect(table.getByRole('row').filter({ hasText: vendorName })).toContainText(
        'Incomplete',
      );
    });
  } finally {
    await Promise.all(opened.map(({ context }) => context.close()));
  }
});
