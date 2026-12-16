// Integration tests of the unified customer/vendor import (master-schema correction 2026-12-16) on a real Postgres.
// Real: every migration, queries as bos_app, the controller behind the production body parser, error filter and raw
// body reader, PartyImportsService, CustomersService.createInTx, VendorsService.createInTx, withTx, audit triggers
// and audit.record(). Faked: request context and authz.assert (which still runs pure can() on a default-grant
// principal). Run: pnpm --filter @bos/api exec vitest run src/modules/party-imports/party-imports.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  PARTY_IMPORT_COLUMNS,
  PARTY_IMPORT_EXAMPLE,
  PartyImportBatchSchema,
  PartyImportDetailSchema,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, organizations } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { zipSync, strToU8 } from 'fflate';
import { Pool } from 'pg';
import request from 'supertest';
import writeXlsxFile from 'write-excel-file/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import type { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { CustomersService } from '../customers/customers.service';
import { VendorsService } from '../vendors/vendors.service';
import { PartyImportExpirySweeper } from './party-import-expiry.sweeper';
import { PartyImportsController } from './party-imports.controller';
import { PartyImportsService } from './party-imports.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
const now = new Date('2026-12-16T04:00:00Z');

type Tenant = { tenantId: string; organizationId: string; idpOrgId: string; userId: string };
let a: Tenant;
let b: Tenant;
let entityA2: string;
const usersA = {} as Record<'founder' | 'sales' | 'procurement', string>;

const current: {
  tenant: Tenant;
  organizationId: string;
  userId: string;
  grants: Map<Permission, Scope>;
} = { tenant: undefined as never, organizationId: '', userId: '', grants: new Map() };
const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const as = (
  role: keyof typeof usersA,
  organizationId = a.organizationId,
  tenant: Tenant = a,
  userId = tenant === a ? usersA[role] : tenant.userId,
) => {
  current.tenant = tenant;
  current.organizationId = organizationId;
  current.userId = userId;
  current.grants = grantsOf(role);
};
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  tenantId: current.tenant.tenantId,
  organizationId: current.organizationId,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: current.tenant.idpOrgId,
  roles: [],
  departmentId: null,
  status: 'active',
  grants: current.grants,
});
const caller = {
  current: () => ({
    scope: { tenantId: current.tenant.tenantId, organizationId: current.organizationId },
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const d = can(principalNow(), action, ref);
    if (!d.allowed)
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
  },
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  const tenant = async (code: string): Promise<Tenant> => {
    const t = await createTenantWithEntity(appPool, { code, name: `Entity ${code}` });
    const { userId } = await createStaffUser(appPool, { ...t });
    return { ...t, userId };
  };
  a = await tenant('IA');
  b = await tenant('IB');
  entityA2 = randomUUID();
  await withTx(db, a, systemActor('test'), (tx) =>
    tx.insert(organizations).values({
      id: entityA2,
      tenantId: a.tenantId,
      organizationId: entityA2,
      code: 'IA2',
      name: 'Second entity',
      legalName: 'Second entity',
    }),
  );
  for (const role of ['founder', 'sales', 'procurement'] as const) {
    usersA[role] = (await createStaffUser(appPool, { ...a, roleKeys: [role] })).userId;
  }
  const audit = new AuditService(db);
  const customersService = new CustomersService(
    db,
    new NumberingService(),
    authz as unknown as AuthzService,
    caller,
    audit,
    () => now,
  );
  const vendorsService = new VendorsService(
    db,
    authz as unknown as AuthzService,
    caller,
    {} as never,
    audit,
    () => now,
  );
  const imports = new PartyImportsService(
    db,
    authz as unknown as AuthzService,
    caller,
    customersService,
    vendorsService,
    audit,
    () => now,
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [PartyImportsController],
    providers: [{ provide: PartyImportsService, useValue: imports }],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => as('founder'));

// ---------------------------------------------------------------------------------------------- helpers

const HEADER = PARTY_IMPORT_COLUMNS.join(',');
let panSeq = 100_000_000;
const newPan = () => String(panSeq++);
const uniq = () => randomUUID().slice(0, 8);
const csvCell = (value: string) => `"${value.replaceAll('"', '""')}"`;
type Cells = Partial<Record<(typeof PARTY_IMPORT_COLUMNS)[number], string>>;
const row = (cells: Cells) => PARTY_IMPORT_COLUMNS.map((c) => csvCell(cells[c] ?? '')).join(',');
const csv = (...rows: Cells[]) => `${HEADER}\r\n${rows.map(row).join('\r\n')}\r\n`;
const upload = (
  body: string | Buffer,
  name = 'file.csv',
  contentType = name.endsWith('.xlsx')
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : name.endsWith('.ods')
      ? 'application/vnd.oasis.opendocument.spreadsheet'
      : 'text/csv',
) =>
  request(baseUrl).post(`/v1/imports?filename=${name}`).set('Content-Type', contentType).send(body);
const detailOf = (body: unknown) => PartyImportDetailSchema.parse(body);
const errorOf = (body: unknown) => ErrorBodySchema.parse(body).error;
const commit = async (id: string) => {
  const res = await request(baseUrl).post(`/v1/imports/${id}/commit`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return detailOf(res.body);
};
async function count(sqlText: string, params: unknown[]): Promise<number> {
  const { rows } = await ownerPool.query<{ n: string }>(sqlText, params);
  return Number(rows[0]!.n);
}
const customersOf = (t: Tenant) =>
  count('SELECT count(*) AS n FROM app.customers WHERE tenant_id = $1', [t.tenantId]);
const vendorsOf = (t: Tenant) =>
  count('SELECT count(*) AS n FROM app.vendors WHERE tenant_id = $1', [t.tenantId]);

function odsFile(rows: string[][]): Buffer {
  const esc = (v: string) =>
    v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const rowXml = rows
    .map(
      (cells) =>
        `<table:table-row>${cells
          .map(
            (cell) =>
              `<table:table-cell office:value-type="string"><text:p>${esc(cell)}</text:p></table:table-cell>`,
          )
          .join('')}</table:table-row>`,
    )
    .join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Sheet1">${rowXml}</table:table></office:spreadsheet></office:body></office:document-content>`;
  return Buffer.from(
    zipSync({
      mimetype: strToU8('application/vnd.oasis.opendocument.spreadsheet'),
      'content.xml': strToU8(xml),
    }),
  );
}

async function xlsxFile(rows: string[][]): Promise<Buffer> {
  return writeXlsxFile(
    rows.map((cells) => cells.map((value) => ({ value }))),
    { sheet: 'Parties' },
  ).toBuffer();
}

// ---------------------------------------------------------------------------------------------- customers/mixed

describe('master-schema customer rows', () => {
  it('previews a mixed customer/vendor file with row errors, writes nothing, then commits only the valid rows', async () => {
    const tag = uniq();
    const pan = newPan();
    const file = csv(
      {
        party_type: 'customer',
        legal_name: `Valid One ${tag}`,
        website: 'example.com',
        pan_vat_no: pan,
        industry: 'Retail',
        address_line: 'Road 1',
        address_city: 'Kathmandu',
        country: 'NP',
        default_currency: 'NPR',
        contact_emails: `ONE-${tag}@Example.com;two-${tag}@example.com`,
        contact_phones: '+977 9812345678',
        contact_phone_labels: 'mobile',
        contact_is_primary: 'yes',
      },
      {
        legal_name: `No Type ${tag}`,
        contact_emails: `notype-${tag}@example.com`,
      },
      { party_type: 'customer' },
      {
        party_type: 'customer',
        legal_name: `Bad Pan ${tag}`,
        pan_vat_no: '12345',
        country: 'NP',
        contact_emails: `badpan-${tag}@example.com`,
      },
      {
        party_type: 'customer',
        legal_name: `Bad Mail ${tag}`,
        country: 'NP',
        contact_emails: 'not-an-email',
      },
      {
        party_type: 'customer',
        legal_name: `Wrong Field ${tag}`,
        country: 'NP',
        kind: 'company',
        vat_registered: 'yes',
        contact_emails: `wrong-${tag}@example.com`,
      },
      {
        party_type: 'customer',
        legal_name: `Valid Two ${tag}`,
        website: 'https://two.example.com',
        address_line: 'Road 6',
        address_city: 'Lalitpur',
        country: 'NP',
        contact_country: 'US',
        default_currency: 'USD',
        contact_emails: `six-${tag}@example.com`,
        contact_phones: '+1 4155552671; +977 9812345678',
        contact_phone_labels: 'mobile; work',
        contact_is_primary: 'no',
      },
      {
        party_type: 'vendor',
        legal_name: `Vendor Mixed ${tag}`,
        website: 'https://vendor.example.com',
        pan_vat_no: newPan(),
        kind: 'sole_proprietor',
        vat_registered: 'yes',
        address_line: 'Balaju',
        address_city: 'Kathmandu',
        country: 'NP',
        default_currency: 'INR',
        contact_name: 'Ram Karki',
        contact_emails: `ram-${tag}@example.com`,
        contact_phones: '+977 9801234567',
        contact_phone_labels: 'mobile',
      },
      {
        party_type: 'vendor',
        legal_name: `Vendor Wrong Field ${tag}`,
        industry: 'Retail',
        country: 'NP',
      },
    );
    const beforeCustomers = await customersOf(a);
    const beforeVendors = await vendorsOf(a);

    const res = await upload(file, 'cards.csv');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const preview = detailOf(res.body);
    expect(preview).toMatchObject({
      kind: 'party',
      status: 'previewed',
      fileName: 'cards.csv',
      rowCount: 9,
      validCount: 3,
      errorCount: 6,
      duplicateCount: 0,
      createdCount: 0,
      createdByUserId: usersA.founder,
      committedAt: null,
    });
    expect(preview.rows.map((r) => [r.line, r.status])).toEqual([
      [2, 'valid'],
      [3, 'error'],
      [4, 'error'],
      [5, 'error'],
      [6, 'error'],
      [7, 'error'],
      [8, 'valid'],
      [9, 'valid'],
      [10, 'error'],
    ]);
    expect(preview.rows[1]!.issues[0]).toMatchObject({ column: 'party_type' });
    expect(preview.rows[2]!.issues[0]).toMatchObject({ column: 'legal_name' });
    expect(preview.rows[3]!.issues[0]).toMatchObject({ column: 'pan_vat_no' });
    expect(preview.rows[4]!.issues[0]).toMatchObject({ column: 'contact_emails' });
    expect(preview.rows[5]!.issues.map((i) => i.column).sort()).toEqual(['kind', 'vat_registered']);
    expect(preview.rows[8]!.issues[0]).toMatchObject({ column: 'industry' });
    expect(await customersOf(a), 'a preview creates no customer').toBe(beforeCustomers);
    expect(await vendorsOf(a), 'a preview creates no vendor').toBe(beforeVendors);

    const done = await commit(preview.id);
    expect(done).toMatchObject({
      status: 'committed',
      validCount: 0,
      createdCount: 3,
      errorCount: 6,
    });
    expect(
      done.rows.filter((r) => r.status === 'created').every((r) => r.recordId !== undefined),
    ).toBe(true);
    expect(await customersOf(a)).toBe(beforeCustomers + 2);
    expect(await vendorsOf(a)).toBe(beforeVendors + 1);

    const { rows } = await ownerPool.query<{
      id: string;
      owner_user_id: string;
      relationship: string;
      website: string | null;
      pan_vat_no: string | null;
      email_norm: string;
      country: string;
      address_line: string | null;
    }>(
      `SELECT c.id, c.owner_user_id, c.relationship, c.website, c.pan_vat_no, k.email_norm, c.country, c.address_line
         FROM app.customers c JOIN app.customer_contacts k ON k.customer_id = c.id AND k.is_primary
        WHERE c.tenant_id = $1 AND c.legal_name = $2`,
      [a.tenantId, `Valid One ${tag}`],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      owner_user_id: usersA.founder,
      relationship: 'prospect',
      website: 'https://example.com/',
      pan_vat_no: pan,
      email_norm: `one-${tag.toLowerCase()}@example.com`.replace('-', '-').toLowerCase(),
      country: 'NP',
      address_line: 'Road 1',
    });
    const emails = await ownerPool.query<{
      email_norm: string;
      is_primary: boolean;
      sort_order: number;
    }>(
      `SELECT e.email_norm, e.is_primary, e.sort_order
         FROM app.customer_contact_emails e JOIN app.customer_contacts k ON k.id = e.contact_id
        WHERE k.tenant_id = $1 AND k.customer_id = $2 ORDER BY e.sort_order`,
      [a.tenantId, rows[0]!.id],
    );
    expect(emails.rows).toEqual([
      { email_norm: `one-${tag}@example.com`, is_primary: true, sort_order: 0 },
      { email_norm: `two-${tag}@example.com`, is_primary: false, sort_order: 1 },
    ]);
    const phones = await ownerPool.query<{
      e164: string;
      label: string | null;
      is_primary: boolean;
    }>(
      `SELECT p.e164, p.label, p.is_primary
         FROM app.customer_contact_phones p JOIN app.customer_contacts k ON k.id = p.contact_id
        WHERE k.tenant_id = $1 AND k.customer_id = $2 ORDER BY p.sort_order`,
      [a.tenantId, rows[0]!.id],
    );
    expect(phones.rows).toEqual([{ e164: '+9779812345678', label: 'mobile', is_primary: true }]);
    // Valid Two: custom country, two phones/labels, non-primary contact after the first primary.
    const two = await ownerPool.query<{ contact_country: string; email_norm: string }>(
      `SELECT k.country AS contact_country, k.email_norm
         FROM app.customer_contacts k JOIN app.customers c ON c.id = k.customer_id
        WHERE c.tenant_id = $1 AND c.legal_name = $2`,
      [a.tenantId, `Valid Two ${tag}`],
    );
    expect(two.rows).toEqual([{ contact_country: 'US', email_norm: `six-${tag}@example.com` }]);
    // Vendor mixed row: drafted with kind sole_proprietor, website, currency and contact.
    const vendor = await ownerPool.query<{
      legal_name: string;
      kind: string;
      vat_registered: boolean;
      website: string | null;
      pan: string | null;
      email_norm: string | null;
      account_currency: string;
    }>(
      `SELECT v.legal_name, v.kind, v.vat_registered, v.website, v.pan, k.email_norm, a.default_currency AS account_currency
         FROM app.vendors v
         JOIN app.vendor_accounts a ON a.vendor_id = v.id
         LEFT JOIN app.vendor_contacts k ON k.vendor_id = v.id
        WHERE v.tenant_id = $1 AND v.legal_name = $2`,
      [a.tenantId, `Vendor Mixed ${tag}`],
    );
    expect(vendor.rows[0]).toMatchObject({
      kind: 'proprietor',
      vat_registered: true,
      website: 'https://vendor.example.com/',
      email_norm: `ram-${tag}@example.com`,
      account_currency: 'INR',
    });
    const audited = await count(
      `SELECT count(*) AS n FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND actor_id = $3`,
      [a.tenantId, rows[0]!.id, usersA.founder],
    );
    expect(audited).toBeGreaterThan(0);
    // The record survives reload, and committing again changes nothing.
    const again = await request(baseUrl).get(`/v1/imports/${preview.id}`);
    expect(detailOf(again.body)).toEqual(done);
    expect(await commit(preview.id)).toEqual(done);
    expect(await customersOf(a)).toBe(beforeCustomers + 2);
    expect(await vendorsOf(a)).toBe(beforeVendors + 1);
  });

  it('groups repeated party_type + legal_name as additional contacts, and keeps types apart', async () => {
    const tag = uniq();
    const file = csv(
      {
        party_type: 'customer',
        legal_name: `Acme ${tag} Pvt. Ltd.`,
        country: 'NP',
        contact_name: 'Sita',
        contact_emails: `sita-${tag}@example.com`,
        contact_is_primary: 'yes',
      },
      {
        party_type: 'customer',
        legal_name: `ACME ${tag} PRIVATE LIMITED`,
        country: 'NP',
        contact_name: 'Ram',
        contact_emails: `ram-${tag}@example.com`,
        contact_is_primary: 'yes',
      },
      {
        party_type: 'customer',
        legal_name: `Acme ${tag} Pvt. Ltd.`,
        country: 'NP',
        contact_name: 'Sita Again',
        contact_emails: `SITA-${tag}@example.com`,
      },
      {
        party_type: 'customer',
        legal_name: `Acme ${tag} Pvt. Ltd.`,
        country: 'NP',
        contact_name: 'No Email Person',
        contact_phones: '+977 9812345678',
      },
      {
        party_type: 'vendor',
        legal_name: `Acme ${tag} Pvt. Ltd.`,
        country: 'NP',
        kind: 'company',
        pan_vat_no: newPan(),
        contact_name: 'Vendor Person',
        contact_emails: `sita-${tag}@example.com`,
      },
    );
    const beforeCustomers = await customersOf(a);
    const beforeVendors = await vendorsOf(a);
    const preview = detailOf((await upload(file)).body);
    expect(preview.rows.map((r) => r.status)).toEqual([
      'valid',
      'valid',
      'duplicate',
      'valid',
      'valid',
    ]);
    expect(preview.rows[2]!.issues[0]!.message).toBe(
      'Same email as line 2 of this file on this organization',
    );
    const done = await commit(preview.id);
    expect(done.createdCount).toBe(4);
    expect(await customersOf(a)).toBe(beforeCustomers + 1);
    expect(await vendorsOf(a)).toBe(beforeVendors + 1);
    const contacts = await ownerPool.query<{
      full_name: string;
      email_norm: string | null;
      is_primary: boolean;
    }>(
      `SELECT k.full_name, k.email_norm, k.is_primary
         FROM app.customer_contacts k JOIN app.customers c ON c.id = k.customer_id
        WHERE c.tenant_id = $1 AND c.legal_name = $2
        ORDER BY k.is_primary DESC, k.full_name`,
      [a.tenantId, `Acme ${tag} Pvt. Ltd.`],
    );
    expect(contacts.rows).toEqual([
      { full_name: 'Sita', email_norm: `sita-${tag}@example.com`, is_primary: true },
      { full_name: 'No Email Person', email_norm: null, is_primary: false },
      { full_name: 'Ram', email_norm: `ram-${tag}@example.com`, is_primary: false },
    ]);
  });

  it('adds a contact to an existing organisation, and skips only an existing contact; same file is idempotent', async () => {
    const tag = uniq();
    const first = csv({
      party_type: 'customer',
      legal_name: `Existing ${tag} Pvt. Ltd.`,
      country: 'NP',
      contact_name: 'Sita',
      contact_emails: `sita-${tag}@example.com`,
      contact_is_primary: 'yes',
    });
    const firstPreview = detailOf((await upload(first)).body);
    await commit(firstPreview.id);
    const afterFirst = await customersOf(a);

    const second = csv(
      {
        party_type: 'customer',
        legal_name: `Existing ${tag} Private Limited`,
        country: 'NP',
        contact_name: 'Ram',
        contact_emails: `ram-${tag}@example.com`,
        contact_is_primary: 'yes',
      },
      {
        party_type: 'customer',
        legal_name: `Existing ${tag} Pvt. Ltd.`,
        country: 'NP',
        contact_name: 'Sita',
        contact_emails: `sita-${tag}@example.com`,
      },
    );
    const secondPreview = detailOf((await upload(second)).body);
    expect(secondPreview.rows.map((r) => r.status)).toEqual(['valid', 'duplicate']);
    const secondDone = await commit(secondPreview.id);
    expect(secondDone).toMatchObject({ createdCount: 1, duplicateCount: 1 });
    expect(await customersOf(a)).toBe(afterFirst);
    const { rows } = await ownerPool.query<{
      full_name: string;
      is_primary: boolean;
      email_norm: string | null;
    }>(
      `SELECT k.full_name, k.is_primary, k.email_norm
         FROM app.customer_contacts k JOIN app.customers c ON c.id = k.customer_id
        WHERE c.tenant_id = $1 AND c.legal_name = $2 ORDER BY k.full_name`,
      [a.tenantId, `Existing ${tag} Pvt. Ltd.`],
    );
    expect(rows).toEqual([
      { full_name: 'Ram', is_primary: false, email_norm: `ram-${tag}@example.com` },
      { full_name: 'Sita', is_primary: true, email_norm: `sita-${tag}@example.com` },
    ]);

    const again = detailOf((await upload(first)).body);
    expect(again).toMatchObject({ validCount: 0, duplicateCount: 1 });
    expect((await commit(again.id)).createdCount).toBe(0);
    expect(await customersOf(a)).toBe(afterFirst);
  });

  it('checks existing records again at commit: an organisation added after preview is not duplicated', async () => {
    const tag = uniq();
    const file = csv({
      party_type: 'customer',
      legal_name: `Raced ${tag}`,
      pan_vat_no: newPan(),
      country: 'NP',
      contact_name: 'Sita',
      contact_emails: `r-${tag}@example.com`,
    });
    const firstPreview = detailOf((await upload(file)).body);
    const secondPreview = detailOf((await upload(file)).body);
    expect(firstPreview.validCount).toBe(1);
    await commit(firstPreview.id);
    const before = await customersOf(a);
    const secondDone = await commit(secondPreview.id);
    expect(secondDone).toMatchObject({ createdCount: 0, duplicateCount: 1 });
    expect(await customersOf(a)).toBe(before);
  });

  it("does not match, reveal or touch another tenant's PAN", async () => {
    const tag = uniq();
    const pan = newPan();
    const file = csv({
      party_type: 'customer',
      legal_name: `Shared Pan ${tag}`,
      pan_vat_no: pan,
      country: 'NP',
      contact_name: 'Sita',
      contact_emails: `s-${tag}@example.com`,
    });
    as('founder', b.organizationId, b);
    const inB = detailOf((await upload(file)).body);
    await commit(inB.id);
    const bBefore = await customersOf(b);
    as('founder');
    const inA = detailOf((await upload(file)).body);
    expect(inA).toMatchObject({ validCount: 1, duplicateCount: 0 });
    expect(JSON.stringify(inA)).not.toContain(b.tenantId);
    await commit(inA.id);
    expect(await customersOf(b)).toBe(bBefore);
    expect(
      await count('SELECT count(*) AS n FROM app.customers WHERE pan_vat_no = $1', [pan]),
    ).toBe(2);
    as('founder', b.organizationId, b);
    expect((await request(baseUrl).get(`/v1/imports/${inA.id}`)).status).toBe(404);
    expect((await request(baseUrl).post(`/v1/imports/${inA.id}/commit`)).status).toBe(404);
    as('founder', entityA2);
    expect((await request(baseUrl).get(`/v1/imports/${inA.id}`)).status).toBe(404);
  });

  it('counts a merged customer PAN as taken, so its row is a duplicate and no commit is aborted', async () => {
    const tag = uniq();
    const panA = newPan();
    const make = async (pan: string, name: string) => {
      const b = detailOf(
        (
          await upload(
            csv({
              party_type: 'customer',
              legal_name: name,
              pan_vat_no: pan,
              country: 'NP',
              contact_name: 'Sita',
              contact_emails: `m-${uniq()}@example.com`,
            }),
          )
        ).body,
      );
      return (await commit(b.id)).rows[0]!.recordId!;
    };
    const merged = await make(panA, `Merged ${tag}`);
    const keep = await make(newPan(), `Keep ${tag}`);
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'merge-test', true),
                set_config('bos.correlation_id', $1, true), set_config('bos.organization_id', $2, true)`,
        [randomUUID(), a.organizationId],
      );
      await client.query('UPDATE app.customers SET merged_into_id = $1 WHERE id = $2', [
        keep,
        merged,
      ]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const preview = detailOf(
      (
        await upload(
          csv({
            party_type: 'customer',
            legal_name: `New Name ${tag}`,
            pan_vat_no: panA,
            country: 'NP',
            contact_name: 'Gita',
            contact_emails: `x-${tag}@example.com`,
          }),
        )
      ).body,
    );
    expect(preview).toMatchObject({ validCount: 0, duplicateCount: 1 });
  });

  it('does not copy uploaded rows into the audit log, only the counts', async () => {
    const tag = uniq();
    const batch = detailOf(
      (
        await upload(
          csv({
            party_type: 'customer',
            legal_name: `Audit ${tag}`,
            country: 'NP',
            contact_name: 'Sita',
            contact_emails: `audit-${tag}@example.com`,
          }),
        )
      ).body,
    );
    const { rows } = await ownerPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM audit.audit_events WHERE tenant_id = $1 AND (before::text LIKE $2 OR after::text LIKE $2 OR meta::text LIKE $2)`,
      [a.tenantId, `%audit-${tag}@example.com%`],
    );
    expect(Number(rows[0]!.n)).toBe(0);
    expect(
      await count(
        `SELECT count(*) AS n FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'party_import.previewed'`,
        [a.tenantId, batch.id],
      ),
    ).toBe(1);
  });

  it('refuses a formula-injection cell, in text columns, and never stores it', async () => {
    const tag = uniq();
    const before = await customersOf(a);
    const file = csv(
      {
        party_type: 'customer',
        legal_name: `=HYPERLINK("http://evil.example","x")`,
        country: 'NP',
      },
      {
        party_type: 'customer',
        legal_name: `Plus ${tag}`,
        address_line: '+1+1',
        address_city: 'Kathmandu',
        country: 'NP',
      },
      {
        party_type: 'customer',
        legal_name: `At ${tag}`,
        address_line: 'Road 3',
        address_city: '@SUM(A1)',
        country: 'NP',
      },
      {
        party_type: 'customer',
        legal_name: `Title ${tag}`,
        contact_name: "=-cmd|'/C calc'!A0",
        country: 'NP',
      },
      {
        party_type: 'customer',
        legal_name: `Web ${tag}`,
        website: '=HYPERLINK("http://evil.example")',
        country: 'NP',
      },
    );
    const preview = detailOf((await upload(file)).body);
    expect(preview.rows.map((r) => r.status)).toEqual([
      'error',
      'error',
      'error',
      'error',
      'error',
    ]);
    expect(preview.rows.flatMap((r) => r.issues.map((i) => i.column))).toEqual([
      'legal_name',
      'address_line',
      'address_city',
      'contact_name',
      'website',
    ]);
    await commit(preview.id);
    expect(await customersOf(a)).toBe(before);
  });

  it('answers malformed or oversized uploads as one clear refusal and keeps no batch', async () => {
    const batches = () =>
      count('SELECT count(*) AS n FROM app.party_import_batches WHERE tenant_id = $1', [
        a.tenantId,
      ]);
    const before = await batches();
    const unterminated = await upload(`${HEADER}\n"never closed\n`);
    expect(unterminated.status).toBe(400);
    expect(errorOf(unterminated.body).message).toMatch(/never closed/);
    expect((await upload('party_type,legal_name,surprise\ncustomer,A,B\n')).status).toBe(400);
    expect((await upload(`${HEADER}\n`)).status).toBe(400);
    const rows = Array.from({ length: 2001 }, (_, i) =>
      row({ party_type: 'customer', legal_name: `N${i}` }),
    ).join('\n');
    expect((await upload(`${HEADER}\n${rows}\n`)).status).toBe(400);
    const big = await upload(
      `${HEADER}\r\n${row({ party_type: 'customer', legal_name: 'x'.repeat(2 * 1024 * 1024) })}\r\n`,
    );
    expect(big.status).toBe(413);
    const wrongType = await request(baseUrl)
      .post('/v1/imports')
      .set('Content-Type', 'application/json')
      .send({ csv: 'x' });
    expect(wrongType.status).toBe(415);
    const nul = await upload(
      `${HEADER}\n${row({ party_type: 'customer', legal_name: 'Acme\u0000Co' })}\n`,
    );
    expect(nul.status).toBe(400);
    const latin1 = await upload(
      Buffer.from(
        `${HEADER}\n${row({ party_type: 'customer', legal_name: 'Café' })}\n`.replace('é', '\xE9'),
        'latin1',
      ),
    );
    expect(latin1.status).toBe(400);
    expect(errorOf(latin1.body).message).toMatch(/UTF-8/);
    const xls = await upload('x', 'legacy.xls', 'text/csv');
    expect(xls.status).toBe(400);
    expect(errorOf(xls.body).message).toMatch(/Upload a \.csv, \.xlsx or \.ods file/);
    expect(await batches(), 'a refused file leaves no batch').toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------- xlsx / ods / aliases

describe('master schema across xlsx, ods and legacy aliases', () => {
  it('reads the same 18 columns from an .xlsx workbook (mixed customer and vendor rows)', async () => {
    const tag = uniq();
    const xlsx = await xlsxFile([
      [...PARTY_IMPORT_COLUMNS],
      [
        'customer',
        `Xlsx Customer ${tag}`,
        'xlsx.example.com',
        newPan(),
        'Retail',
        '',
        '',
        'Road 1',
        'Kathmandu',
        'NP',
        'NPR',
        'Sita',
        'Manager',
        `xlsx-${tag}@example.com`,
        '+977 9812345678',
        'mobile',
        '',
        'yes',
      ],
      [
        'vendor',
        `Xlsx Vendor ${tag}`,
        '',
        newPan(),
        '',
        'company',
        'yes',
        'Balaju',
        'Kathmandu',
        'NP',
        'NPR',
        'Ram',
        '',
        `xlsxv-${tag}@example.com`,
        '+977 9801234567',
        'work',
        'NP',
        'yes',
      ],
    ]);
    const res = await upload(xlsx, 'cards.xlsx');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const preview = detailOf(res.body);
    expect(preview.rows.map((r) => r.status)).toEqual(['valid', 'valid']);
    const done = await commit(preview.id);
    expect(done.createdCount).toBe(2);
    expect(await customersOf(a)).toBeGreaterThan(0);
    expect(
      await count(
        'SELECT count(*) AS n FROM app.customers WHERE tenant_id = $1 AND legal_name = $2',
        [a.tenantId, `Xlsx Customer ${tag}`],
      ),
    ).toBe(1);
    expect(
      await count(
        'SELECT count(*) AS n FROM app.vendors WHERE tenant_id = $1 AND legal_name = $2',
        [a.tenantId, `Xlsx Vendor ${tag}`],
      ),
    ).toBe(1);
  });

  it('reads the same 18 columns from an .ods spreadsheet, including invalid rows with clear errors', async () => {
    const tag = uniq();
    const ods = odsFile([
      [...PARTY_IMPORT_COLUMNS],
      [
        'customer',
        `Ods Customer ${tag}`,
        '',
        '',
        'Banking',
        '',
        '',
        'Dillibazar',
        'Kathmandu',
        'NP',
        'NPR',
        'Sujan',
        'IT Head',
        `ods-${tag}@example.com;ods2-${tag}@example.com`,
        '+977 1-4437401',
        'landline',
        '',
        'yes',
      ],
      ['customer', `Bad Ods ${tag}`, '', '12345', 'Retail', '', '', '', '', 'NP'],
    ]);
    const res = await upload(ods, 'cards.ods');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const preview = detailOf(res.body);
    expect(preview.rows.map((r) => r.status)).toEqual(['valid', 'error']);
    expect(preview.rows[1]!.issues[0]!.column).toBe('pan_vat_no');
    expect((await commit(preview.id)).createdCount).toBe(1);
    const emails = await ownerPool.query<{ email_norm: string }>(
      `SELECT e.email_norm FROM app.customer_contact_emails e
         JOIN app.customer_contacts k ON k.id = e.contact_id
         JOIN app.customers c ON c.id = k.customer_id
        WHERE c.tenant_id = $1 AND c.legal_name = $2 ORDER BY e.sort_order`,
      [a.tenantId, `Ods Customer ${tag}`],
    );
    expect(emails.rows.map((r) => r.email_norm)).toEqual([
      `ods-${tag}@example.com`,
      `ods2-${tag}@example.com`,
    ]);
  });

  it('accepts the master header with legacy column aliases (pan, address_country, contact_email, contact_phone)', async () => {
    const tag = uniq();
    const file = [
      'party_type,legal_name,pan,address_line,address_city,address_country,contact_email,contact_phone,contact_country',
      `vendor,Alias Vendor ${tag},${newPan()},Balaju,Kathmandu,Nepal,alias-${tag}@Example.com,+977 9801234567,`,
    ].join('\n');
    const preview = detailOf((await upload(file)).body);
    // country must be a 2-letter code; 'Nepal' is refused on the country alias column.
    expect(preview.rows[0]!.status).toBe('error');
    expect(preview.rows[0]!.issues[0]!.column).toBe('country');
    const good = [
      'party_type,legal_name,pan,address_line,address_city,address_country,contact_email,contact_phone,contact_country',
      `vendor,Alias Vendor ${tag},${newPan()},Balaju,Kathmandu,Np,alias-${tag}@Example.com,+977 9801234567,`,
    ].join('\n');
    const ok = detailOf((await upload(good)).body);
    expect(ok.rows[0]!.status).toBe('valid');
    expect((await commit(ok.id)).createdCount).toBe(1);
    const rowDb = await ownerPool.query<{ pan: string; email_norm: string; country: string }>(
      `SELECT v.pan, k.email_norm, k.country
         FROM app.vendors v JOIN app.vendor_contacts k ON k.vendor_id = v.id
        WHERE v.tenant_id = $1 AND v.legal_name = $2`,
      [a.tenantId, `Alias Vendor ${tag}`],
    );
    expect(rowDb.rows[0]).toMatchObject({
      email_norm: `alias-${tag}@example.com`.toLowerCase(),
      country: 'NP',
    });
  });
});

// ---------------------------------------------------------------------------------------------- vendors

describe('vendor rows (master schema)', () => {
  it('creates draft vendors without a PAN, with accounts, websites, contacts and default currency', async () => {
    const tag = uniq();
    const pan1 = newPan();
    const pan2 = newPan();
    const file = csv(
      {
        party_type: 'vendor',
        legal_name: `Everest ${tag}`,
        website: 'everest.example.com',
        pan_vat_no: pan1,
        kind: 'company',
        vat_registered: 'yes',
        address_line: 'Balaju Industrial Area',
        address_city: 'Kathmandu',
        country: '',
        default_currency: 'NPR',
        contact_name: 'Ram Karki',
        contact_title: 'Sales Manager',
        contact_emails: `ram-${tag}@example.com; sales-${tag}@example.com`,
        contact_phones: '+977 980-1234567; +1 4155552671',
        contact_phone_labels: 'mobile; work',
        contact_country: '',
        contact_is_primary: 'yes',
      },
      {
        party_type: 'vendor',
        legal_name: `Overseas ${tag}`,
        kind: 'foreign',
        vat_registered: 'no',
        country: 'IN',
        contact_name: 'Ann Lee',
        contact_emails: `ann-${tag}@example.com`,
        contact_phones: '+91 9812345678',
        contact_country: 'US',
      },
      {
        party_type: 'vendor',
        legal_name: `No Pan ${tag}`,
        kind: 'individual',
        country: 'NP',
        contact_name: 'Solo Person',
        contact_emails: `solo-${tag}@example.com`,
      },
      {
        party_type: 'vendor',
        legal_name: `Dup Pan ${tag}`,
        kind: 'company',
        pan_vat_no: pan1,
        country: 'NP',
      },
      {
        party_type: 'vendor',
        legal_name: `Sole ${tag}`,
        kind: 'sole_proprietor',
        pan_vat_no: pan2,
        country: 'NP',
      },
    );
    const before = await vendorsOf(a);
    const preview = detailOf((await upload(file)).body);
    expect(preview.rows.map((r) => r.status)).toEqual([
      'valid',
      'valid',
      'valid',
      'duplicate',
      'valid',
    ]);
    expect(await vendorsOf(a)).toBe(before);
    const done = await commit(preview.id);
    expect(done).toMatchObject({
      kind: 'vendor',
      status: 'committed',
      createdCount: 4,
      duplicateCount: 1,
      errorCount: 0,
    });
    expect(await vendorsOf(a)).toBe(before + 4);
    const { rows } = await ownerPool.query<{
      legal_name: string;
      status: string;
      kind: string;
      website: string | null;
      vat_registered: boolean;
      country: string;
      pan: string | null;
      accounts: string;
      contacts: string;
    }>(
      `SELECT v.legal_name, v.status, v.kind, v.website, v.vat_registered, v.country, v.pan,
              (SELECT count(*) FROM app.vendor_accounts x WHERE x.vendor_id = v.id AND x.organization_id = $2) AS accounts,
              (SELECT count(*) FROM app.vendor_contacts k WHERE k.vendor_id = v.id) AS contacts
         FROM app.vendors v WHERE v.tenant_id = $1 AND v.legal_name LIKE $3 ORDER BY v.legal_name`,
      [a.tenantId, a.organizationId, `%${tag}`],
    );
    expect(
      rows.map((r) => [
        r.legal_name,
        r.status,
        r.kind,
        r.vat_registered,
        r.country,
        r.accounts,
        r.contacts,
      ]),
    ).toEqual([
      [`Everest ${tag}`, 'draft', 'company', true, 'NP', '1', '1'],
      [`No Pan ${tag}`, 'draft', 'individual', false, 'NP', '1', '1'],
      [`Overseas ${tag}`, 'draft', 'foreign', false, 'IN', '1', '1'],
      [`Sole ${tag}`, 'draft', 'proprietor', false, 'NP', '1', '0'],
    ]);
    const everest = rows.find((r) => r.legal_name === `Everest ${tag}`)!;
    const contacts = await ownerPool.query<{
      name: string;
      email_norm: string;
      country: string;
      e164: string;
      label: string | null;
      is_primary: boolean;
    }>(
      `SELECT k.full_name AS name, k.email_norm, k.country, p.e164, p.label, p.is_primary
         FROM app.vendor_contacts k JOIN app.vendor_contact_phones p ON p.contact_id = k.id
        WHERE k.tenant_id = $1 AND k.vendor_id = (SELECT id FROM app.vendors WHERE tenant_id = $1 AND legal_name = $2)
        ORDER BY p.sort_order`,
      [a.tenantId, `Everest ${tag}`],
    );
    expect(contacts.rows).toEqual([
      {
        name: 'Ram Karki',
        email_norm: `ram-${tag}@example.com`,
        country: 'NP',
        e164: '+9779801234567',
        label: 'mobile',
        is_primary: true,
      },
      {
        name: 'Ram Karki',
        email_norm: `ram-${tag}@example.com`,
        country: 'NP',
        e164: '+14155552671',
        label: 'work',
        is_primary: false,
      },
    ]);
    const emails = await ownerPool.query<{ email_norm: string; is_primary: boolean }>(
      `SELECT e.email_norm, e.is_primary FROM app.vendor_contact_emails e
        WHERE e.tenant_id = $1 AND e.contact_id IN (SELECT id FROM app.vendor_contacts WHERE vendor_id = $2)
        ORDER BY e.sort_order`,
      [
        a.tenantId,
        everest.legal_name === `Everest ${tag}`
          ? (
              await ownerPool.query<{ id: string }>(
                'SELECT id FROM app.vendors WHERE tenant_id = $1 AND legal_name = $2',
                [a.tenantId, `Everest ${tag}`],
              )
            ).rows[0]!.id
          : '',
      ],
    );
    expect(emails.rows).toEqual([
      { email_norm: `ram-${tag}@example.com`, is_primary: true },
      { email_norm: `sales-${tag}@example.com`, is_primary: false },
    ]);
    // The same file again: nothing is created.
    const again = detailOf((await upload(file)).body);
    expect(again).toMatchObject({ validCount: 0, duplicateCount: 5, errorCount: 0 });
    await commit(again.id);
    expect(await vendorsOf(a)).toBe(before + 4);
  });

  it("keeps a vendor contact's own country from contact_country, independent of its phones", async () => {
    const tag = uniq();
    const file = csv(
      {
        party_type: 'vendor',
        legal_name: `Mumbai ${tag}`,
        kind: 'foreign',
        country: 'IN',
        contact_name: 'Ann Lee',
        contact_emails: `ann-${tag}@example.com`,
        contact_phones: '+1 4155552671; +91 9812345678',
        contact_phone_labels: 'mobile; work',
        contact_country: 'US',
      },
      {
        party_type: 'vendor',
        legal_name: `Pune ${tag}`,
        kind: 'foreign',
        country: 'IN',
        contact_name: 'Raj Rao',
        contact_emails: `raj-${tag}@example.com`,
        contact_phones: '+91 9812345679',
        contact_country: '',
      },
    );
    const preview = detailOf((await upload(file)).body);
    expect(preview.rows.map((r) => [r.status, r.issues])).toEqual([
      ['valid', []],
      ['valid', []],
    ]);
    await commit(preview.id);
    const { rows } = await ownerPool.query<{
      legal_name: string;
      vendor_country: string;
      contact_country: string;
      country: string;
      e164: string;
      is_primary: boolean;
    }>(
      `SELECT v.legal_name, v.country AS vendor_country, k.country AS contact_country, p.country, p.e164, p.is_primary
         FROM app.vendors v
         JOIN app.vendor_contacts k ON k.vendor_id = v.id
         JOIN app.vendor_contact_phones p ON p.contact_id = k.id
        WHERE v.tenant_id = $1 AND v.legal_name LIKE $2
        ORDER BY v.legal_name, p.is_primary DESC, p.e164`,
      [a.tenantId, `%${tag}`],
    );
    expect(rows).toEqual([
      {
        legal_name: `Mumbai ${tag}`,
        vendor_country: 'IN',
        contact_country: 'US',
        country: 'US',
        e164: '+14155552671',
        is_primary: true,
      },
      {
        legal_name: `Mumbai ${tag}`,
        vendor_country: 'IN',
        contact_country: 'US',
        country: 'IN',
        e164: '+919812345678',
        is_primary: false,
      },
      {
        legal_name: `Pune ${tag}`,
        vendor_country: 'IN',
        contact_country: 'IN',
        country: 'IN',
        e164: '+919812345679',
        is_primary: true,
      },
    ]);
  });

  it('still notes a vendor created under an existing name, without rereading the table per row', async () => {
    const tag = uniq();
    const first = csv({
      party_type: 'vendor',
      legal_name: `Same Name ${tag} Pvt. Ltd.`,
      kind: 'company',
      pan_vat_no: newPan(),
      country: 'NP',
    });
    await commit(detailOf((await upload(first)).body).id);
    const second = csv({
      party_type: 'vendor',
      legal_name: `SAME NAME ${tag} Private Limited`,
      kind: 'company',
      pan_vat_no: newPan(),
      country: 'NP',
    });
    const batch = detailOf((await upload(second)).body);
    expect(batch.validCount).toBe(1);
    const done = await commit(batch.id);
    const created = done.rows[0]!.recordId!;
    expect(
      await count(
        `SELECT count(*) AS n FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'vendor.created_with_same_name'`,
        [a.tenantId, created],
      ),
    ).toBe(1);
  });

  it("does not match another tenant's vendor PAN", async () => {
    const tag = uniq();
    const pan = newPan();
    const file = csv({
      party_type: 'vendor',
      legal_name: `Pan Twin ${tag}`,
      kind: 'company',
      pan_vat_no: pan,
      country: 'NP',
    });
    as('founder', b.organizationId, b);
    await commit(detailOf((await upload(file)).body).id);
    as('founder');
    const inA = detailOf((await upload(file)).body);
    expect(inA).toMatchObject({ validCount: 1, duplicateCount: 0 });
    await commit(inA.id);
    expect(await count('SELECT count(*) AS n FROM app.vendors WHERE pan = $1', [pan])).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------- template

describe('the one master template', () => {
  it('imports its example row as the template writes it (phones behind an apostrophe) with no issues', async () => {
    const phonesAt = PARTY_IMPORT_COLUMNS.indexOf('contact_phones');
    const example = PARTY_IMPORT_EXAMPLE.map((cell, i) => (i === phonesAt ? `'${cell}` : cell));
    const fileCsv = `${HEADER}\r\n${example.map(csvCell).join(',')}\r\n`;
    const preview = detailOf((await upload(fileCsv)).body);
    expect(preview.rows.map((r) => [r.status, r.issues])).toEqual([['valid', []]]);
    const done = await commit(preview.id);
    expect(done.createdCount).toBe(1);
    const { rows } = await ownerPool.query<{ e164: string; is_primary: boolean }>(
      `SELECT p.e164, p.is_primary
         FROM app.customers c
         JOIN app.customer_contacts k ON k.customer_id = c.id
         JOIN app.customer_contact_phones p ON p.contact_id = k.id
        WHERE c.tenant_id = $1 AND c.legal_name = $2
        ORDER BY p.sort_order`,
      [a.tenantId, PARTY_IMPORT_EXAMPLE[1]],
    );
    expect(rows).toEqual([
      { e164: '+9779812345678', is_primary: true },
      { e164: '+97714123456', is_primary: false },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------- authz and record

describe('who may import, and the record', () => {
  it('allows a single-type file with that grant and needs both grants for a mixed file', async () => {
    const tag = uniq();
    const customerOnly = csv({
      party_type: 'customer',
      legal_name: `Authz Customer ${tag}`,
      country: 'NP',
    });
    const vendorOnly = csv({
      party_type: 'vendor',
      legal_name: `Authz Vendor ${tag}`,
      country: 'NP',
      kind: 'company',
    });
    // Procurement cannot upload a customer row (nor a mixed file); sales cannot upload a vendor row.
    as('procurement');
    expect((await upload(customerOnly)).status).toBe(403);
    as('sales');
    expect((await upload(vendorOnly)).status).toBe(403);
    // Each may upload and commit their own kind.
    const salesCustomer = detailOf((await upload(customerOnly)).body);
    expect(salesCustomer).toMatchObject({ kind: 'customer', validCount: 1 });
    expect((await request(baseUrl).post(`/v1/imports/${salesCustomer.id}/commit`)).status).toBe(
      200,
    );
    as('procurement');
    const procurementVendor = detailOf((await upload(vendorOnly)).body);
    expect(procurementVendor).toMatchObject({ kind: 'vendor', validCount: 1 });
    expect((await request(baseUrl).post(`/v1/imports/${procurementVendor.id}/commit`)).status).toBe(
      200,
    );
    // A mixed file needs both grants: neither single-grant role may start or read it.
    const mixed = csv(
      { party_type: 'customer', legal_name: `Authz Mixed C ${tag}`, country: 'NP' },
      {
        party_type: 'vendor',
        legal_name: `Authz Mixed V ${tag}`,
        country: 'NP',
        kind: 'company',
      },
    );
    expect((await upload(mixed)).status).toBe(403);
    as('sales');
    expect((await upload(mixed)).status).toBe(403);
    as('founder');
    const preview = detailOf((await upload(mixed)).body);
    expect(preview).toMatchObject({ kind: 'party', validCount: 2 });
    as('sales');
    expect((await request(baseUrl).get(`/v1/imports/${preview.id}`)).status).toBe(403);
    expect((await request(baseUrl).post(`/v1/imports/${preview.id}/commit`)).status).toBe(403);
    as('founder');
    expect((await request(baseUrl).post(`/v1/imports/${preview.id}/commit`)).status).toBe(200);
  });

  it('lists the newest batches without their rows', async () => {
    as('founder');
    const list = (await request(baseUrl).get('/v1/imports')).body as Record<string, unknown>[];
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((row) => !('rows' in row))).toBe(true);
    const partyList = (await request(baseUrl).get('/v1/imports?kind=party')).body as unknown[];
    expect(partyList.map((x) => PartyImportBatchSchema.parse(x).kind)).toEqual(
      partyList.map(() => 'party'),
    );
  });

  it('keeps a committed batch final in the database', async () => {
    const preview = detailOf(
      (await upload(csv({ party_type: 'customer', legal_name: `Final ${uniq()}`, country: 'NP' })))
        .body,
    );
    await commit(preview.id);
    await expect(
      ownerPool.query(`UPDATE app.party_import_batches SET file_name = 'x' WHERE id = $1`, [
        preview.id,
      ]),
    ).rejects.toThrow(/final/);
    await expect(
      ownerPool.query('DELETE FROM app.party_import_batches WHERE id = $1', [preview.id]),
    ).rejects.toThrow(/never deleted/);
  });
});

// Last on purpose: the sweep expires every previewed batch older than 7 days in the whole database.
describe('an unused preview expires after 7 days (FU11)', () => {
  const DAY = 24 * 60 * 60_000;
  const sweeper = () => new PartyImportExpirySweeper(db, new AuditService(db));
  const batch = async (id: string) =>
    (
      await ownerPool.query<{ status: string; rows: unknown[]; row_count: number }>(
        'SELECT status, rows, row_count FROM app.party_import_batches WHERE id = $1',
        [id],
      )
    ).rows[0]!;
  const preview = async (name: string) =>
    detailOf(
      (
        await upload(
          csv({ party_type: 'customer', legal_name: `${name} ${uniq()}`, country: 'NP' }),
        )
      ).body,
    );

  it('expires a stale previewed batch, clears rows, keeps young/committed batches, and repeats safely', async () => {
    const stale = await preview('Stale');
    const young = await preview('Young');
    const committed = await preview('Committed');
    await withTx(db, a, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.party_import_batches SET created_at = ${new Date(now.getTime() + 5 * DAY).toISOString()}::timestamptz WHERE id = ${young.id}::uuid`,
      ),
    );
    await commit(committed.id);
    expect((await batch(stale.id)).rows).toHaveLength(1);
    const early = await sweeper().sweep(new Date(now.getTime() + 7 * DAY - 60 * 60_000));
    expect(early.expired).toBe(0);
    expect((await batch(stale.id)).status).toBe('previewed');
    const later = new Date(now.getTime() + 8 * DAY);
    const first = await sweeper().sweep(later);
    expect(first.failed).toBe(0);
    expect(first.expired).toBeGreaterThanOrEqual(1);
    expect(await batch(stale.id)).toMatchObject({ status: 'expired', rows: [], row_count: 1 });
    expect((await batch(young.id)).status).toBe('previewed');
    expect((await batch(committed.id)).status).toBe('committed');
    expect(
      await count(
        `SELECT count(*) AS n FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'party_import.expired'`,
        [a.tenantId, stale.id],
      ),
    ).toBe(1);
    expect((await sweeper().sweep(later)).expired).toBe(0);
    const read = detailOf((await request(baseUrl).get(`/v1/imports/${stale.id}`).expect(200)).body);
    expect(read).toMatchObject({ status: 'expired', rows: [], rowCount: 1 });
    const refused = await request(baseUrl).post(`/v1/imports/${stale.id}/commit`);
    expect(refused.status).toBe(409);
    expect(errorOf(refused.body).message).toMatch(/expired/);
  });

  it('refuses an expired batch that still holds rows', async () => {
    const kept = await preview('Kept');
    await expect(
      ownerPool.query(`UPDATE app.party_import_batches SET status = 'expired' WHERE id = $1`, [
        kept.id,
      ]),
    ).rejects.toThrow(/party_import_batches_rows_check/);
    await withTx(db, a, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.party_import_batches SET status = 'expired', rows = '[]'::jsonb WHERE id = ${kept.id}::uuid`,
      ),
    );
    expect((await batch(kept.id)).status).toBe('expired');
  });
});
