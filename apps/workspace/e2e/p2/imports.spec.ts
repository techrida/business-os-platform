import { PARTY_IMPORT_COLUMNS } from '@bos/contracts';
import { expect, test, type Page } from '@playwright/test';
import writeXlsxFile from 'write-excel-file/node';

import { signInAs, type Signed } from '../helpers/memo-flow';
import { createPartyViaUi, panelByTitle, uniquePan } from '../helpers/parties';

/**
 * The unified 19-column (A:S) master import against the real stack: one upload creates a new party with a
 * multi-email contact, a second row for the same legal_name adds another role and contact, and a near-match row
 * offers the Q-7 choice between a new organization and attaching the role and contacts to the existing party.
 * The same schema is read from a CSV file and from an .xlsx workbook.
 */

type ImportFormat = 'csv' | 'xlsx';

type ImportColumn = (typeof PARTY_IMPORT_COLUMNS)[number];

const row = (cells: Partial<Record<ImportColumn, string>>): string[] =>
  PARTY_IMPORT_COLUMNS.map((column) => cells[column] ?? '');

function toCsv(rows: readonly (readonly string[])[]): Buffer {
  const text =
    rows
      .map((cells) =>
        cells
          .map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
          .join(','),
      )
      .join('\r\n') + '\r\n';
  return Buffer.from(text, 'utf8');
}

async function toXlsx(rows: readonly (readonly string[])[]): Promise<Buffer> {
  const cells = rows.map((values) => values.map((value) => ({ value })));
  return writeXlsxFile(cells, { sheet: 'Parties' }).toBuffer();
}

function testRows(tag: string) {
  const newName = `New Import Beta${tag}`;
  const existingName = `Everest Existing Alpha${tag}`;
  const nearName = `Himalayan Neighbor Gamma${tag}`;
  const newDomain = `new-${tag}.example.test`;
  const sharedDomain = `shared-${tag}.example.test`;
  const email = {
    created: `existing@${sharedDomain}`,
    sita: `sita@${newDomain}`,
    billing: `billing@${newDomain}`,
    ramesh: `ramesh@${newDomain}`,
    near: `ram@${sharedDomain}`,
  };
  const pan = uniquePan();
  const rows = [
    [...PARTY_IMPORT_COLUMNS],
    row({
      party_type: 'customer',
      legal_name: newName,
      website: `https://new-${tag}.example.test`,
      pan_vat_no: pan,
      industry: 'Retail',
      address_line: '12 Lakeside',
      address_city: 'Pokhara',
      country: 'NP',
      contact_name: 'Sita Sharma',
      contact_title: 'Accounts',
      contact_emails: `${email.sita}; ${email.billing}`,
      contact_phones: '+977 9812345678',
      contact_phone_labels: 'mobile',
      contact_country: 'NP',
      contact_is_primary: 'yes',
      contact_email_labels: 'work; billing',
    }),
    row({
      party_type: 'vendor',
      legal_name: newName,
      country: 'NP',
      contact_name: 'Ramesh Vendor',
      contact_title: 'Procurement',
      contact_emails: email.ramesh,
      contact_country: 'NP',
      contact_is_primary: 'no',
    }),
    row({
      party_type: 'vendor',
      legal_name: nearName,
      country: 'NP',
      contact_name: 'Ram Karki',
      contact_emails: email.near,
      contact_country: 'NP',
    }),
  ];
  return { rows, newName, existingName, nearName, newDomain, sharedDomain, email, pan };
}

async function uploadAndOpenPreview(
  page: Page,
  input: {
    format: ImportFormat;
    fileName: string;
    rows: readonly (readonly string[])[];
  },
): Promise<void> {
  const buffer = input.format === 'csv' ? toCsv(input.rows) : await toXlsx(input.rows);
  await page.goto('/imports');
  await page.waitForLoadState('networkidle');
  await page.locator('input[type="file"][name="file"]').setInputFiles({
    name: input.fileName,
    mimeType:
      input.format === 'csv'
        ? 'text/csv'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  });
  await page.getByRole('button', { name: 'Check the file' }).click();
  await page.waitForURL(/\/imports\/result\/[0-9a-f-]{36}$/);
}

async function runMasterImport(
  page: Page,
  input: { format: ImportFormat; fileName: string },
): Promise<void> {
  const tag = String(Date.now());
  const fixture = testRows(tag);
  const existingId = await createPartyViaUi(page, {
    legalName: fixture.existingName,
    roles: ['customer'],
    contactName: 'Existing Contact',
    email: fixture.email.created,
  });

  await test.step('preview the 19-column file: a new party, a role attach and a Q-7 near match', async () => {
    await uploadAndOpenPreview(page, {
      format: input.format,
      fileName: input.fileName,
      rows: fixture.rows,
    });
    await expect(
      page.getByRole('heading', { level: 1, name: `Check ${input.fileName}` }),
    ).toBeVisible();

    const rowsTable = page.getByRole('table', { name: 'Rows of the import' });
    const newRows = rowsTable.getByRole('row').filter({ hasText: fixture.newName });
    const nearRow = rowsTable.getByRole('row').filter({ hasText: fixture.nearName });
    await expect(newRows).toHaveCount(2);
    await expect(newRows.first()).toContainText('Ready to import');
    await expect(nearRow).toContainText('Ready to import');

    // Q-7: the shared email domain warns about the existing organization, and offers new / attach.
    await expect(nearRow).toContainText('Possible existing organization (near match):');
    await expect(nearRow).toContainText(fixture.existingName);
    await expect(nearRow).toContainText('Same email domain');
    await expect(nearRow.getByLabel('Choice for line 4')).toBeVisible();
  });

  await test.step('save the Q-7 choice: new first, then attach to the existing organization', async () => {
    const rowsTable = page.getByRole('table', { name: 'Rows of the import' });
    const nearRow = rowsTable.getByRole('row').filter({ hasText: fixture.nearName });
    const choice = nearRow.locator('select[name="choice"]');

    await choice.selectOption('new');
    await nearRow.getByRole('button', { name: 'Save choice' }).click();
    await expect(page.getByText('Choice saved: Create a new organization')).toBeVisible();

    await choice.selectOption(`attach:${existingId}`);
    await nearRow.getByRole('button', { name: 'Save choice' }).click();
    await expect(
      page.getByText(
        'Choice saved: Attach this role and its contacts to the existing organization',
      ),
    ).toBeVisible();
    await expect(nearRow).toContainText(fixture.existingName);
  });

  await test.step('commit the preview and verify the created and attached parties', async () => {
    await page.getByRole('button', { name: 'Import 3 rows', exact: true }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: `Imported ${input.fileName}` }),
    ).toBeVisible();
    const rowsTable = page.getByRole('table', { name: 'Rows of the import' });
    await expect(rowsTable.getByText('Created', { exact: true })).toHaveCount(3);

    // The new organization has both roles and the multi-email contact, with its neutral party code.
    await page.goto(`/parties?q=${encodeURIComponent(fixture.newName)}`);
    const partiesTable = page.getByRole('table', { name: 'Parties' });
    await partiesTable.getByRole('link', { name: fixture.newName, exact: true }).click();
    await page.waitForURL(/\/parties\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: fixture.newName })).toBeVisible();
    await expect(
      panelByTitle(page, 'Organization').locator('dl > div').filter({ hasText: 'Party code' }),
    ).toContainText(/PTY-/);
    const roles = panelByTitle(page, 'Roles');
    await expect(roles.getByText('Customer', { exact: true })).toBeVisible();
    await expect(roles.getByText('Vendor', { exact: true })).toBeVisible();
    const contacts = panelByTitle(page, 'Contacts');
    await expect(contacts.getByText('Sita Sharma', { exact: true })).toBeVisible();
    await expect(contacts.getByText('Ramesh Vendor', { exact: true })).toBeVisible();
    await expect(
      contacts.getByRole('link', { name: fixture.email.sita, exact: true }),
    ).toBeVisible();
    await expect(
      contacts.getByRole('link', { name: fixture.email.billing, exact: true }),
    ).toBeVisible();
    await expect(
      contacts.getByRole('link', { name: fixture.email.ramesh, exact: true }),
    ).toBeVisible();
    await expect(contacts.locator('a[href="tel:+9779812345678"]')).toBeVisible();

    // The attach choice added the vendor role and contact to the same existing organization (no new UUID).
    await page.goto(`/parties/${existingId}`);
    await expect(page.getByRole('heading', { level: 1, name: fixture.existingName })).toBeVisible();
    const existingRoles = panelByTitle(page, 'Roles');
    await expect(existingRoles.getByText('Customer', { exact: true })).toBeVisible();
    await expect(existingRoles.getByText('Vendor', { exact: true })).toBeVisible();
    const existingContacts = panelByTitle(page, 'Contacts');
    await expect(existingContacts.getByText('Existing Contact', { exact: true })).toBeVisible();
    await expect(existingContacts.getByText('Ram Karki', { exact: true })).toBeVisible();
    await expect(
      existingContacts.getByRole('link', { name: fixture.email.near, exact: true }),
    ).toBeVisible();

    await page.goto(`/parties?q=${encodeURIComponent(fixture.nearName)}`);
    await expect(
      page
        .getByRole('table', { name: 'Parties' })
        .getByRole('link', { name: fixture.nearName, exact: true }),
    ).toHaveCount(0);
  });
}

for (const { format, fileName } of [
  { format: 'csv', fileName: 'master-import.csv' },
  { format: 'xlsx', fileName: 'master-import.xlsx' },
] as const) {
  test(`the 19-column master import (${format.toUpperCase()}) creates a party, attaches a role and resolves a near match`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const opened: Signed[] = [];
    try {
      const founder = await signInAs(browser, baseURL ?? 'https://app.localhost', 'founder');
      opened.push(founder);
      await runMasterImport(founder.page, { format, fileName });
    } finally {
      await Promise.all(opened.map(({ context }) => context.close()));
    }
  });
}
