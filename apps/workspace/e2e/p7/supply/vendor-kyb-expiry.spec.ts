import { expect, test, type Page } from '@playwright/test';

import { signInAs, type Signed } from '../../helpers/memo-flow';
import { fillDateField } from '../../helpers/date-fields';
import { minimalPdf } from '../../helpers/pdf-fixture';

async function startKyb(page: Page) {
  await page.getByRole('button', { name: 'Start KYB review' }).click();
  const dialog = page.getByRole('dialog', { name: 'Start KYB review?' });
  await dialog.getByRole('button', { name: 'Start KYB review' }).click();
  await expect(page.getByRole('link', { name: /Open the KYB case/ })).toBeVisible();
  await page.getByRole('link', { name: /Open the KYB case/ }).click();
  await expect(page.getByRole('heading', { name: 'Verification case' })).toBeVisible();
}

test('a tax clearance attachment can be updated with a new expiry date', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const opened: Signed[] = [];
  try {
    const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
    opened.push(founder);
    const { page } = founder;
    const suffix = Date.now();

    await page.goto('/vendors/new');
    await page.getByLabel('Legal name').fill(`Taxing Matters ${suffix}`);
    await page.getByLabel('Contact name', { exact: true }).fill('Tax Contact');
    await page
      .getByRole('textbox', { name: 'PAN', exact: true })
      .fill(String(suffix).slice(-9).padStart(9, '0'));
    // Q-5: a domestic vendor needs an address before its KYB review can start.
    await page.getByLabel('Address', { exact: true }).fill('Teku Road 4');
    await page.getByLabel('City', { exact: true }).fill('Kathmandu');
    await page.getByRole('button', { name: 'Add vendor', exact: true }).click();
    await expect(page).toHaveURL(/\/vendors\/[0-9a-f-]{36}\?created=1/);

    // Q-5: the primary contact needs a phone or email; the first contact starts with its name only.
    await page.getByLabel('Name', { exact: true }).fill('Tax Email Contact');
    await page.getByLabel('Email 1 address', { exact: true }).fill(`tax.${suffix}@example.test`);
    await page.getByRole('button', { name: 'Add contact', exact: true }).click();
    await expect(page.getByText('Tax Email Contact was added.')).toBeVisible();
    await page
      .getByRole('button', { name: 'Make Tax Email Contact the primary contact', exact: true })
      .click();
    await expect(
      page
        .getByRole('row')
        .filter({ hasText: 'Tax Email Contact' })
        .getByText('Primary contact', { exact: true }),
    ).toBeVisible();

    await startKyb(page);
    const taxRow = page.getByRole('row').filter({
      has: page.getByRole('rowheader', { name: 'Tax clearance certificate' }),
    });
    await taxRow.getByRole('button', { name: 'Upload Tax clearance certificate' }).click();
    await taxRow.locator('input[type="file"]').setInputFiles({
      name: `tax-clearance-${suffix}.pdf`,
      mimeType: 'application/pdf',
      buffer: minimalPdf('S11 tax clearance'),
    });
    await fillDateField(page, 'Expiry date', '2030-01-15');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('File attached', { exact: true })).toBeVisible();

    await taxRow.getByRole('button', { name: 'Change Tax clearance certificate' }).click();
    await fillDateField(page, 'Expiry date', '2031-01-15');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Expiry saved', { exact: true })).toBeVisible();
    await page.reload();
    await expect(taxRow.locator('time[datetime="2031-01-15"]')).toBeVisible();
  } finally {
    await Promise.all(opened.map((signed) => signed.context.close()));
  }
});
