// Integration test for migrations 0981_party_unified_schema and 0982_party_unified_cleanup:
//   * migrates to 0980, seeds split customers/vendors/contacts/phones/idp_orgs, then applies 0981 and 0982;
//   * checks preserved UUIDs, neutral party codes and legacy aliases, legal forms and party fields;
//   * checks role/contact FKs, idp_orgs uniqueness, slim profiles, dropped tables and the contract guard;
//   * checks checkTenancy, checkRls and checkAudit on the migrated schema, and the audited migration actor;
//   * checks the preflight abort on a duplicate PAN/VAT across customers and vendors.
// Needs Docker: databases of their own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/migration-party-unified.test.ts
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assertAudit } from './check-audit.js';
import { assertRls } from './check-rls.js';
import { assertTenancy } from './check-tenancy.js';
import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const BEFORE_TAG = '0980_approval_same_person_policy';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

const journal = JSON.parse(
  await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
) as { entries: JournalEntry[] };

let before0980: string;
const temporaryFolders: string[] = [];
let seeded: TestDatabase;
let seededPool: Pool;
let main: TenantWithEntity;
let second: TenantWithEntity;
let staffA: string;
let staffB: string;
const ids = {
  orphanParty: randomUUID(),
  v1Party: randomUUID(),
  c1Party: randomUUID(),
  c2Party: randomUUID(),
  v2Party: randomUUID(),
  bParty: randomUUID(),
  customerContact1: randomUUID(),
  customerContact2: randomUUID(),
  vendorContact1: randomUUID(),
  customerPhone1: randomUUID(),
  customerPhone2: randomUUID(),
  vendorPhone1: randomUUID(),
  idpC1: randomUUID(),
  idpV1: randomUUID(),
};

/** Runs fn in one transaction as a test actor for `entity`; rolls back on a throw. */
async function inTx<T>(
  pool: Pool,
  entity: TenantWithEntity | { tenantId: string; organizationId: string },
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'system:party-unified-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.ip', '', true),
              set_config('bos.user_agent', '', true),
              set_config('bos.tenant_id', $2, true),
              set_config('bos.organization_id', $3, true)`,
      [randomUUID(), entity.tenantId, entity.organizationId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** The journal subset through `lastTag`, copied into a temporary migrations folder. */
async function journalThrough(lastTag: string, name: string): Promise<string> {
  const index = journal.entries.findIndex((entry) => entry.tag === lastTag);
  expect(index, `${lastTag} is in the journal`).toBeGreaterThan(0);
  const folder = await mkdtemp(join(tmpdir(), `bos-${name}-`));
  temporaryFolders.push(folder);
  await mkdir(join(folder, 'meta'));
  const entries = journal.entries.slice(0, index + 1);
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  return folder;
}

async function seedLegacyData(pool: Pool): Promise<void> {
  main = await createTenantWithEntity(pool, { name: 'Main tenant' });
  second = await createTenantWithEntity(pool, { name: 'Second tenant' });
  ({ userId: staffA } = await createStaffUser(pool, {
    tenantId: main.tenantId,
    organizationId: main.organizationId,
    idpOrgId: main.idpOrgId,
  }));
  ({ userId: staffB } = await createStaffUser(pool, {
    tenantId: main.tenantId,
    organizationId: main.organizationId,
    idpOrgId: main.idpOrgId,
  }));

  await inTx(pool, main, async (c) => {
    await c.query(
      `INSERT INTO app.parties (id, tenant_id, kind, code, name, created_at, updated_at) VALUES
         ($1, $6, 'customer', 'ORPHAN-P', 'Orphan Party', '2025-11-01T00:00:00Z', '2025-11-01T00:00:00Z'),
         ($2, $6, 'vendor', 'VEN-abcdef123456', 'Legacy Vendor One', '2025-12-01T00:00:00Z', '2025-12-01T00:00:00Z'),
         ($3, $6, 'customer', 'LEGACY-C1', 'Acme Legacy Name', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
         ($4, $6, 'customer', 'LEGACY-C2', 'India Co Old', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z'),
         ($5, $6, 'vendor', 'VEN-foreign999', 'Global Old', '2026-01-03T00:00:00Z', '2026-01-03T00:00:00Z')`,
      [ids.orphanParty, ids.v1Party, ids.c1Party, ids.c2Party, ids.v2Party, main.tenantId],
    );
    await c.query(
      `INSERT INTO app.customers
         (id, tenant_id, number, legal_name, name_norm, pan_vat_no, industry, relationship, owner_user_id,
          default_currency, country, address_line, address_city)
       VALUES
         ($1, $3, 'CUS-2082/83-00001', 'Acme Pvt. Ltd.', 'acme pvt ltd', '301234567', 'IT', 'active', $4,
          NULL, 'NP', 'Durbar Marg 1', 'Kathmandu'),
         ($2, $3, 'CUS-IN-0001', 'India Co', 'india co', NULL, NULL, 'prospect', NULL,
          'USD', 'IN', 'MG Road 2', 'Bengaluru')`,
      [ids.c1Party, ids.c2Party, main.tenantId, staffA],
    );
    await c.query(
      `INSERT INTO app.vendors
         (id, tenant_id, legal_name, kind, pan, vat_registered, country, status, created_by, address_line, address_city)
       VALUES
         ($1, $3, 'Ram Proprietor', 'individual', '301234568', false, 'NP', 'draft', $4, 'Lakeside 2', 'Pokhara'),
         ($2, $3, 'Global Inc', 'foreign', NULL, true, 'US', 'draft', $4, NULL, NULL)`,
      [ids.v1Party, ids.v2Party, main.tenantId, staffA],
    );
    await c.query(
      `INSERT INTO app.idp_orgs (id, tenant_id, zitadel_org_id, kind, party_id, name) VALUES
         ($1, $3, $4, 'customer', $5, 'Acme portal'),
         ($2, $3, $6, 'vendor', $7, 'Ram portal')`,
      [
        ids.idpC1,
        ids.idpV1,
        main.tenantId,
        `idp-c1-${main.tenantId}`,
        ids.c1Party,
        `idp-v1-${main.tenantId}`,
        ids.v1Party,
      ],
    );
    await c.query(
      `INSERT INTO app.customer_contacts
         (id, tenant_id, customer_id, full_name, email_norm, title, is_primary, version, country,
          receives_billing, removed_at, removed_by, created_at, updated_at)
       VALUES
         ($1, $4, $3, 'Sita Billing', 'billing@acme.test', 'CFO', true, 3, 'NP', true, NULL, NULL,
          '2026-01-01T01:00:00Z', '2026-01-01T01:00:00Z'),
         ($2, $4, $3, 'Old Contact', NULL, NULL, false, 1, 'NP', false, '2026-01-05T00:00:00Z', $5,
          '2026-01-01T02:00:00Z', '2026-01-01T02:00:00Z')`,
      [ids.customerContact1, ids.customerContact2, ids.c1Party, main.tenantId, staffB],
    );
    await c.query(
      `INSERT INTO app.vendor_contacts
         (id, tenant_id, vendor_id, full_name, email_norm, title, is_primary, version, country, created_at, updated_at)
       VALUES ($1, $2, $3, 'Hank Vendor', 'hank@globex.test', 'Manager', true, 2, 'NP',
               '2025-12-02T00:00:00Z', '2025-12-02T00:00:00Z')`,
      [ids.vendorContact1, main.tenantId, ids.v1Party],
    );
    await c.query(
      `INSERT INTO app.customer_contact_phones
         (id, tenant_id, contact_id, country, e164, label, sort_order, is_primary, created_at)
       VALUES
         ($1, $3, $4, 'NP', '+9779812345678', 'mobile', 0, true, '2026-01-01T03:00:00Z'),
         ($2, $3, $4, 'NP', '+97714234567', 'landline', 1, false, '2026-01-01T04:00:00Z')`,
      [ids.customerPhone1, ids.customerPhone2, main.tenantId, ids.customerContact1],
    );
    await c.query(
      `INSERT INTO app.vendor_contact_phones
         (id, tenant_id, contact_id, country, e164, label, sort_order, is_primary, created_at)
       VALUES ($1, $2, $3, 'NP', '+9779800000000', 'mobile', 0, true, '2025-12-02T01:00:00Z')`,
      [ids.vendorPhone1, main.tenantId, ids.vendorContact1],
    );
  });

  await inTx(pool, second, async (c) => {
    await c.query(
      `INSERT INTO app.parties (id, tenant_id, kind, code, name, created_at, updated_at)
       VALUES ($1, $2, 'vendor', 'B-OLD-CODE', 'Tenant B Party', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')`,
      [ids.bParty, second.tenantId],
    );
  });
}

async function columnsOf(pool: Pool, table: string): Promise<string[]> {
  const { rows } = await pool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = $1 ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((r) => r.column_name);
}

async function constraintsOf(pool: Pool, table: string): Promise<Record<string, string>> {
  const { rows } = await pool.query<{ conname: string; definition: string; validated: boolean }>(
    `SELECT con.conname, pg_get_constraintdef(con.oid) AS definition, con.convalidated AS validated
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app' AND c.relname = $1`,
    [table],
  );
  return Object.fromEntries(rows.map((r) => [r.conname, r.definition]));
}

async function fkTos(pool: Pool, parent: string): Promise<Record<string, string>> {
  const { rows } = await pool.query<{ conname: string; child: string; definition: string }>(
    `SELECT con.conname, c.relname AS child, pg_get_constraintdef(con.oid) AS definition
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_class p ON p.oid = con.confrelid
       JOIN pg_namespace pn ON pn.oid = p.relnamespace
      WHERE con.contype = 'f' AND n.nspname = 'app' AND pn.nspname = 'app' AND p.relname = $1`,
    [parent],
  );
  return Object.fromEntries(rows.map((r) => [r.conname, `${r.child}: ${r.definition}`]));
}

beforeAll(async () => {
  before0980 = await journalThrough(BEFORE_TAG, 'before-0980');
  seeded = await createTestDatabase({ migrated: false });
  seededPool = new Pool({ connectionString: seeded.ownerUrl, max: 2 });
  await runMigrations(seeded.ownerUrl, before0980);
  await seedLegacyData(seededPool);
  await runMigrations(seeded.ownerUrl);
}, 240_000);

afterAll(async () => {
  await seededPool?.end();
  await seeded?.drop();
  await Promise.all(temporaryFolders.map((folder) => rm(folder, { recursive: true, force: true })));
});

const ROLE_FK_CONSTRAINTS = [
  'activities_customer_role_fk',
  'contracts_customer_party_fk',
  'customers_party_fk',
  'delivery_orders_customer_party_fk',
  'idp_orgs_tenant_party_kind_fk',
  'invoices_customer_party_fk',
  'journal_lines_customer_party_fk',
  'journal_lines_vendor_party_fk',
  'leads_customer_role_fk',
  'manual_journal_lines_customer_party_fk',
  'manual_journal_lines_vendor_party_fk',
  'open_items_customer_party_fk',
  'open_items_vendor_party_fk',
  'opportunities_customer_role_fk',
  'payments_customer_party_fk',
  'project_handovers_customer_party_fk',
  'projects_customer_party_fk',
  'quotations_customer_party_fk',
  'sales_orders_customer_party_fk',
  'stock_returns_party_fk',
  'stock_serials_customer_party_fk',
  'test_memos_customer_party_fk',
  'vendor_bill_submissions_vendor_party_fk',
  'vendor_delivery_notices_vendor_party_fk',
  'vendors_party_fk',
  'verification_cases_party_fk',
];

const CONTACT_FK_CONSTRAINTS = [
  'activities_contact_fk',
  'contracts_contact_fk',
  'leads_contact_fk',
  'opportunities_contact_fk',
  'party_contact_emails_contact_fk',
  'party_contact_phones_contact_fk',
  'projects_customer_contact_fk',
  'quotation_versions_contact_fk',
];

describe('0981/0982 unified party migration', () => {
  it('preserves parties UUIDs and backfills neutral codes and organization fields', async () => {
    const { rows } = await seededPool.query<{
      id: string;
      code: string;
      legal_name: string;
      kind: string;
      pan_vat_no: string | null;
      industry: string | null;
      vat_registered: boolean;
      address_line: string | null;
      address_city: string | null;
      country: string;
      default_currency: string | null;
      created_at: Date;
    }>(
      `SELECT id, code, legal_name, kind, pan_vat_no, industry, vat_registered, address_line, address_city,
              country, default_currency, created_at
         FROM app.parties WHERE tenant_id = $1`,
      [main.tenantId],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[ids.orphanParty]).toMatchObject({
      code: 'PTY-LEGACY-000001',
      legal_name: 'Orphan Party',
      kind: 'company',
      pan_vat_no: null,
      industry: null,
      vat_registered: false,
      address_line: null,
      address_city: null,
      country: 'NP',
      default_currency: null,
    });
    expect(byId[ids.v1Party]).toMatchObject({
      code: 'PTY-LEGACY-000002',
      legal_name: 'Ram Proprietor',
      kind: 'proprietor',
      pan_vat_no: '301234568',
      vat_registered: false,
      address_line: 'Lakeside 2',
      address_city: 'Pokhara',
      country: 'NP',
      default_currency: 'NPR',
    });
    expect(byId[ids.c1Party]).toMatchObject({
      code: 'PTY-LEGACY-000003',
      legal_name: 'Acme Pvt. Ltd.',
      kind: 'company',
      pan_vat_no: '301234567',
      industry: 'IT',
      vat_registered: false,
      address_line: 'Durbar Marg 1',
      address_city: 'Kathmandu',
      country: 'NP',
      default_currency: 'NPR',
    });
    expect(byId[ids.c2Party]).toMatchObject({
      code: 'PTY-LEGACY-000004',
      legal_name: 'India Co',
      kind: 'foreign',
      pan_vat_no: null,
      industry: null,
      vat_registered: false,
      country: 'IN',
      default_currency: 'USD',
    });
    expect(byId[ids.v2Party]).toMatchObject({
      code: 'PTY-LEGACY-000005',
      legal_name: 'Global Inc',
      kind: 'foreign',
      pan_vat_no: null,
      vat_registered: true,
      address_line: null,
      address_city: null,
      country: 'US',
      default_currency: 'USD',
    });
    expect(byId[ids.orphanParty]?.created_at.toISOString()).toBe('2025-11-01T00:00:00.000Z');

    const other = await seededPool.query<{ code: string; kind: string }>(
      'SELECT code, kind FROM app.parties WHERE id = $1',
      [ids.bParty],
    );
    expect(other.rows).toEqual([{ code: 'PTY-LEGACY-000001', kind: 'company' }]);
  });

  it('backfills party_roles from customers, vendors and existing parties.kind rows', async () => {
    const { rows } = await seededPool.query<{ party_id: string; role: string }>(
      `SELECT party_id, role FROM app.party_roles WHERE tenant_id = $1 ORDER BY party_id, role`,
      [main.tenantId],
    );
    expect(rows.map((r) => [r.party_id, r.role]).sort()).toEqual(
      [
        [ids.c1Party, 'customer'],
        [ids.c2Party, 'customer'],
        [ids.orphanParty, 'customer'],
        [ids.v1Party, 'vendor'],
        [ids.v2Party, 'vendor'],
      ].sort(),
    );
    const other = await seededPool.query<{ party_id: string; role: string }>(
      `SELECT party_id, role FROM app.party_roles WHERE tenant_id = $1 ORDER BY party_id, role`,
      [second.tenantId],
    );
    expect(other.rows).toEqual([{ party_id: ids.bParty, role: 'vendor' }]);
  });

  it('copies contacts, phones, emails and role flags preserving ids', async () => {
    const contacts = await seededPool.query<{
      id: string;
      party_id: string;
      full_name: string;
      title: string | null;
      email_norm: string | null;
      country: string;
      is_primary: boolean;
      receives_billing: boolean;
      receives_procurement: boolean;
      portal_contact: boolean;
      removed_at: Date | null;
      removed_by: string | null;
      sort_order: number;
      version: number;
    }>(
      `SELECT id, party_id, full_name, title, email_norm, country, is_primary, receives_billing,
              receives_procurement, portal_contact, removed_at, removed_by, sort_order, version
         FROM app.party_contacts WHERE tenant_id = $1 ORDER BY id`,
      [main.tenantId],
    );
    const byId = Object.fromEntries(contacts.rows.map((r) => [r.id, r]));
    expect(byId[ids.customerContact1]).toMatchObject({
      party_id: ids.c1Party,
      full_name: 'Sita Billing',
      title: 'CFO',
      email_norm: 'billing@acme.test',
      country: 'NP',
      is_primary: true,
      receives_billing: true,
      receives_procurement: false,
      portal_contact: false,
      removed_at: null,
      removed_by: null,
      sort_order: 0,
      version: 3,
    });
    expect(byId[ids.customerContact2]).toMatchObject({
      party_id: ids.c1Party,
      full_name: 'Old Contact',
      email_norm: null,
      is_primary: false,
      receives_billing: false,
      removed_by: staffB,
      version: 1,
    });
    expect(byId[ids.customerContact2]?.removed_at?.toISOString()).toBe('2026-01-05T00:00:00.000Z');
    expect(byId[ids.vendorContact1]).toMatchObject({
      party_id: ids.v1Party,
      full_name: 'Hank Vendor',
      email_norm: 'hank@globex.test',
      is_primary: true,
      receives_billing: false,
      receives_procurement: true,
      portal_contact: false,
      removed_at: null,
      version: 2,
    });

    const phones = await seededPool.query<{
      id: string;
      contact_id: string;
      country: string;
      e164: string;
      label: string | null;
      sort_order: number;
      is_primary: boolean;
    }>(
      `SELECT id, contact_id, country, e164, label, sort_order, is_primary
         FROM app.party_contact_phones WHERE tenant_id = $1 ORDER BY id`,
      [main.tenantId],
    );
    const phonesById = Object.fromEntries(phones.rows.map((r) => [r.id, r]));
    expect(phones.rows).toHaveLength(3);
    expect(phonesById[ids.customerPhone1]).toMatchObject({
      contact_id: ids.customerContact1,
      country: 'NP',
      e164: '+9779812345678',
      label: 'mobile',
      sort_order: 0,
      is_primary: true,
    });
    expect(phonesById[ids.customerPhone2]).toMatchObject({
      contact_id: ids.customerContact1,
      e164: '+97714234567',
      label: 'landline',
      sort_order: 1,
      is_primary: false,
    });
    expect(phonesById[ids.vendorPhone1]).toMatchObject({
      contact_id: ids.vendorContact1,
      e164: '+9779800000000',
      label: 'mobile',
      is_primary: true,
    });

    const emails = await seededPool.query<{
      contact_id: string;
      email_norm: string;
      label: string | null;
      sort_order: number;
      is_primary: boolean;
    }>(
      `SELECT contact_id, email_norm, label, sort_order, is_primary
         FROM app.party_contact_emails WHERE tenant_id = $1 ORDER BY contact_id`,
      [main.tenantId],
    );
    expect(emails.rows).toEqual(
      [
        {
          contact_id: ids.customerContact1,
          email_norm: 'billing@acme.test',
          label: null,
          sort_order: 0,
          is_primary: true,
        },
        {
          contact_id: ids.vendorContact1,
          email_norm: 'hank@globex.test',
          label: null,
          sort_order: 0,
          is_primary: true,
        },
      ].sort((a, b) => a.contact_id.localeCompare(b.contact_id)),
    );
  });

  it('records customer numbers and old party codes in party_aliases', async () => {
    const { rows } = await seededPool.query<{
      party_id: string;
      code: string;
      kind: string;
    }>('SELECT party_id, code, kind FROM app.party_aliases WHERE tenant_id = $1 ORDER BY code', [
      main.tenantId,
    ]);
    expect(rows).toEqual([
      { party_id: ids.c1Party, code: 'CUS-2082/83-00001', kind: 'customer_number' },
      { party_id: ids.c2Party, code: 'CUS-IN-0001', kind: 'customer_number' },
      { party_id: ids.c1Party, code: 'LEGACY-C1', kind: 'legacy' },
      { party_id: ids.c2Party, code: 'LEGACY-C2', kind: 'legacy' },
      { party_id: ids.orphanParty, code: 'ORPHAN-P', kind: 'legacy' },
      { party_id: ids.v1Party, code: 'VEN-abcdef123456', kind: 'vendor_code' },
      { party_id: ids.v2Party, code: 'VEN-foreign999', kind: 'vendor_code' },
    ]);
    const other = await seededPool.query<{ party_id: string; code: string; kind: string }>(
      'SELECT party_id, code, kind FROM app.party_aliases WHERE tenant_id = $1',
      [second.tenantId],
    );
    expect(other.rows).toEqual([{ party_id: ids.bParty, code: 'B-OLD-CODE', kind: 'legacy' }]);
  });

  it('drops the split contact/phone tables and slims customers and vendors', async () => {
    for (const table of [
      'app.customer_contacts',
      'app.vendor_contacts',
      'app.customer_contact_phones',
      'app.vendor_contact_phones',
    ]) {
      const { rows } = await seededPool.query<{ present: string | null }>(
        'SELECT to_regclass($1)::text AS present',
        [table],
      );
      expect(rows[0], table).toEqual({ present: null });
    }
    expect(await columnsOf(seededPool, 'parties')).toEqual(
      expect.arrayContaining([
        'legal_name',
        'website',
        'pan_vat_no',
        'industry',
        'kind',
        'vat_registered',
        'address_line',
        'address_city',
        'country',
        'default_currency',
      ]),
    );
    expect(await columnsOf(seededPool, 'parties')).not.toContain('name');

    const customerColumns = await columnsOf(seededPool, 'customers');
    for (const dropped of [
      'number',
      'legal_name',
      'name_norm',
      'pan_vat_no',
      'industry',
      'default_currency',
      'country',
      'address_line',
      'address_city',
    ]) {
      expect(customerColumns, dropped).not.toContain(dropped);
    }
    expect(customerColumns).toEqual(
      expect.arrayContaining([
        'id',
        'tenant_id',
        'party_kind',
        'relationship',
        'owner_user_id',
        'merged_into_id',
        'logo_document_id',
        'reminders_opt_out',
        'reminders_opt_out_reason',
        'version',
        'created_at',
        'updated_at',
      ]),
    );

    const vendorColumns = await columnsOf(seededPool, 'vendors');
    for (const dropped of [
      'legal_name',
      'kind',
      'pan',
      'vat_registered',
      'country',
      'address_line',
      'address_city',
    ]) {
      expect(vendorColumns, dropped).not.toContain(dropped);
    }
    expect(vendorColumns).toEqual(
      expect.arrayContaining([
        'id',
        'tenant_id',
        'party_kind',
        'status',
        'owner_user_id',
        'created_by',
        'approved_by',
        'logo_document_id',
        'version',
        'created_at',
        'updated_at',
      ]),
    );
  });

  it('retargets every role and contact FK and widens the import batch kind', async () => {
    const roleFks = await fkTos(seededPool, 'party_roles');
    expect(Object.keys(roleFks).sort()).toEqual([...ROLE_FK_CONSTRAINTS].sort());
    for (const [name, definition] of Object.entries(roleFks)) {
      expect(definition, name).toContain('REFERENCES app.party_roles(tenant_id, party_id, role)');
    }

    const contactFks = await fkTos(seededPool, 'party_contacts');
    expect(Object.keys(contactFks).sort()).toEqual([...CONTACT_FK_CONSTRAINTS].sort());

    const partiesFks = await fkTos(seededPool, 'parties');
    expect(Object.keys(partiesFks).sort()).toEqual(
      ['party_aliases_party_fk', 'party_contacts_party_fk', 'party_roles_party_fk'].sort(),
    );

    const idp = await constraintsOf(seededPool, 'idp_orgs');
    expect(idp['idp_orgs_tenant_party_kind_unique']).toBe('UNIQUE (tenant_id, party_id, kind)');
    expect(idp['idp_orgs_tenant_party_unique']).toBeUndefined();
    expect(idp['idp_orgs_tenant_party_kind_fk']).toContain(
      'REFERENCES app.party_roles(tenant_id, party_id, role)',
    );

    const batches = await constraintsOf(seededPool, 'party_import_batches');
    expect(batches['party_import_batches_kind_check']).toMatch(
      /'customer'.*'vendor'.*'partner'.*'party'/,
    );
    const parties = await constraintsOf(seededPool, 'parties');
    expect(parties['parties_kind_check']).toMatch(/'company'.*'proprietor'.*'foreign'/);
    expect(parties['parties_foreign_country_check']).toBeDefined();
    expect(parties['parties_pan_vat_no_check']).toBeDefined();
    expect(parties['parties_domestic_pan_vat_no_check']).toBeDefined();
    expect(parties['parties_address_check']).toBeDefined();
    expect(parties['parties_country_check']).toBeDefined();
    expect(parties['parties_default_currency_check']).toBeDefined();
    expect(parties['parties_tenant_id_unique']).toBe('UNIQUE (tenant_id, id)');
    expect(parties['parties_tenant_id_kind_unique']).toBeUndefined();

    const domestic = await seededPool.query<{ convalidated: boolean }>(
      `SELECT convalidated FROM pg_constraint WHERE conname = 'parties_domestic_pan_vat_no_check'`,
    );
    expect(domestic.rows).toEqual([{ convalidated: false }]);

    const { rows: partyIndexes } = await seededPool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'app' AND tablename = 'parties'`,
    );
    const indexNames = partyIndexes.map((r) => r.indexname);
    expect(indexNames).toEqual(
      expect.arrayContaining([
        'parties_code_trgm_idx',
        'parties_legal_name_trgm_idx',
        'parties_pan_vat_no_trgm_idx',
        'parties_tenant_kind_idx',
        'parties_tenant_country_idx',
        'parties_tenant_pan_vat_no_unique',
      ]),
    );
    expect(indexNames).not.toContain('parties_name_trgm_idx');

    const { rows: fn } = await seededPool.query<{ definition: string }>(
      `SELECT pg_get_functiondef('app.contract_versions_guard'::regproc) AS definition`,
    );
    expect(fn[0]?.definition).toContain('"app"."parties"');
    expect(fn[0]?.definition).not.toContain('"app"."customers"');
  });

  it('enforces the role through party_roles and passes the guards on the migrated schema', async () => {
    await expect(
      inTx(seededPool, main, (c) =>
        c.query('INSERT INTO app.customers (id, tenant_id) VALUES ($1, $2)', [
          ids.v1Party,
          main.tenantId,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'customers_party_fk' });

    await expect(assertTenancy(seededPool)).resolves.toBeUndefined();
    await expect(assertRls(seededPool)).resolves.toBeUndefined();
    await expect(assertAudit(seededPool)).resolves.toBeUndefined();

    const events = await seededPool.query<{ organization_id: string }>(
      `SELECT DISTINCT organization_id FROM audit.audit_events
        WHERE actor_id = 'system:migration-0981' AND tenant_id = $1`,
      [main.tenantId],
    );
    expect(events.rows).toEqual([{ organization_id: main.organizationId }]);
    const secondEvents = await seededPool.query<{ organization_id: string }>(
      `SELECT DISTINCT organization_id FROM audit.audit_events
        WHERE actor_id = 'system:migration-0981' AND tenant_id = $1`,
      [second.tenantId],
    );
    expect(secondEvents.rows).toEqual([{ organization_id: second.organizationId }]);
  });
});

describe('0981 preflight', () => {
  it('aborts cleanly on a duplicate PAN/VAT across customers and vendors', async () => {
    const folder = await journalThrough(BEFORE_TAG, 'preflight-0980');
    const testDb = await createTestDatabase({ migrated: false });
    const pool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
    try {
      await runMigrations(testDb.ownerUrl, folder);
      const tenant = await createTenantWithEntity(pool);
      const { userId } = await createStaffUser(pool, {
        tenantId: tenant.tenantId,
        organizationId: tenant.organizationId,
        idpOrgId: tenant.idpOrgId,
      });
      const customerParty = randomUUID();
      const vendorParty = randomUUID();
      await inTx(pool, tenant, async (c) => {
        await c.query(
          `INSERT INTO app.parties (id, tenant_id, kind, code, name) VALUES
             ($1, $3, 'customer', 'PRE-C', 'Pre Customer'),
             ($2, $3, 'vendor', 'PRE-V', 'Pre Vendor')`,
          [customerParty, vendorParty, tenant.tenantId],
        );
        await c.query(
          `INSERT INTO app.customers
             (id, tenant_id, number, legal_name, name_norm, pan_vat_no, country, address_line, address_city)
           VALUES ($1, $2, 'CUS-PRE-1', 'Pre Customer', 'pre customer', '301234567', 'NP', 'Road 1', 'City')`,
          [customerParty, tenant.tenantId],
        );
        await c.query(
          `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
           VALUES ($1, $2, 'Pre Vendor', 'company', '301234567', 'NP', $3)`,
          [vendorParty, tenant.tenantId, userId],
        );
      });
      await expect(runMigrations(testDb.ownerUrl)).rejects.toThrow(/duplicate PAN\/VAT/);
      const { rows: rolledBack } = await pool.query<{ party_roles: string | null }>(
        `SELECT to_regclass('app.party_roles')::text AS party_roles`,
      );
      expect(rolledBack[0]?.party_roles).toBeNull();
      const { rows: nameColumn } = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name = 'parties' AND column_name = 'name'`,
      );
      expect(nameColumn).toHaveLength(1);
      const { rows: ledger } = await pool.query<{ tag: string }>(
        `SELECT 1 AS tag FROM drizzle.__drizzle_migrations`,
      );
      expect(ledger.length).toBeGreaterThan(0);
    } finally {
      await pool.end();
      await testDb.drop();
    }
  }, 180_000);
});
