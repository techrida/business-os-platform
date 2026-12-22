// Integration tests of the unified 19-column party import (v0.8.0, 0981) on a real Postgres (Testcontainers; needs
// Docker). Real: every migration, queries as bos_app, the controller behind the production body parser, error filter
// and raw upload reader, PartyImportsService, PartiesService.createInTx, PartyRolesService.attachRoleInTx,
// PartyContactsService.createInTx, NumberingService, withTx, the audit triggers and audit.record(). Faked: the request
// context (our caller) and authz.assert, which still runs the real pure can() on a fake principal holding a role's
// DEFAULT grants, so each 403 is the decision the role gets in production.
// Run: pnpm --filter @bos/api exec vitest run src/modules/party-imports
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  PARTY_IMPORT_COLUMNS,
  PartyImportBatchSchema,
  PartyImportDetailSchema,
  type CreatePartyBody,
  type PartyDto,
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
import { strToU8, zipSync } from 'fflate';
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
import { PartyContactsService } from '../parties/party-contacts.service';
import { PartyRolesService } from '../parties/party-roles.service';
import { PartiesService } from '../parties/parties.service';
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
let partiesService: PartiesService;
let rolesService: PartyRolesService;
let contactsService: PartyContactsService;
let importsService: PartyImportsService;
const now = new Date('2026-12-20T04:00:00Z');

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
  orgKind: Principal['orgKind'];
  partyId: string | null;
} = {
  tenant: undefined as never,
  organizationId: '',
  userId: '',
  grants: new Map(),
  orgKind: 'staff',
  partyId: null,
};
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
  current.orgKind = 'staff';
  current.partyId = null;
};
const asPortal = (partyId: string) => {
  as('sales');
  current.orgKind = 'customer';
  current.partyId = partyId;
  current.grants = new Map<Permission, Scope>([['partners.read', 'customer_org']]);
};
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  tenantId: current.tenant.tenantId,
  organizationId: current.organizationId,
  orgKind: current.orgKind,
  partyId: current.partyId,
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
  contactsService = new PartyContactsService(
    db,
    authz as unknown as AuthzService,
    caller,
    () => now,
  );
  rolesService = new PartyRolesService(db, authz as unknown as AuthzService, caller, () => now);
  partiesService = new PartiesService(
    db,
    new NumberingService(),
    authz as unknown as AuthzService,
    caller,
    rolesService,
    contactsService,
    () => now,
  );
  importsService = new PartyImportsService(
    db,
    authz as unknown as AuthzService,
    caller,
    partiesService,
    rolesService,
    contactsService,
    audit,
    () => now,
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [PartyImportsController],
    providers: [
      { provide: PartyImportsService, useValue: importsService },
      { provide: PartyRolesService, useValue: rolesService },
      { provide: PartyContactsService, useValue: contactsService },
    ],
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
const partiesOf = (t: Tenant) =>
  count('SELECT count(*) AS n FROM app.parties WHERE tenant_id = $1', [t.tenantId]);

function odsFile(rows: readonly (readonly string[])[]): Buffer {
  const esc = (value: string) =>
    value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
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

async function xlsxFile(rows: readonly (readonly string[])[]): Promise<Buffer> {
  return writeXlsxFile(
    rows.map((cells) => cells.map((value) => ({ value }))),
    { sheet: 'Parties' },
  ).toBuffer();
}

/** The contact part of a CreatePartyBody, with defaults for the fields the schema fills. */
const contactOf = (over: Record<string, unknown> = {}) => ({
  fullName: 'Sita Sharma',
  country: 'NP' as const,
  phones: [],
  receivesBilling: false,
  receivesProcurement: false,
  portalContact: false,
  ...over,
});

async function createExistingParty(over: Partial<CreatePartyBody> = {}): Promise<PartyDto> {
  return partiesService.create({
    legalName: `Existing ${uniq()}`,
    roles: ['customer'],
    country: 'NP',
    vatRegistered: false,
    contact: contactOf(),
    ...over,
  });
}

// ---------------------------------------------------------------------------------------------- master schema

describe('master-schema 19-column file across party types', () => {
  it('previews a mixed customer/vendor/partner file with row errors and duplicates, writes nothing, then commits the valid rows', async () => {
    as('founder');
    const tag = uniq();
    const pan1 = newPan();
    const pan2 = newPan();
    const file = csv(
      {
        party_type: 'customer',
        legal_name: `Alpha ${tag} Pvt. Ltd.`,
        website: 'example.com',
        pan_vat_no: pan1,
        industry: 'Retail',
        kind: 'company',
        vat_registered: 'yes',
        address_line: 'Road 1',
        address_city: 'Kathmandu',
        country: 'NP',
        default_currency: 'NPR',
        contact_name: 'Sita Sharma',
        contact_title: 'Accounts Manager',
        contact_emails: `ACCOUNTS-${tag}@Example.com; billing-${tag}@example.com`,
        contact_phones: '+977 9812345678; +977 1-4123456',
        contact_phone_labels: 'mobile; landline',
        contact_country: 'NP',
        contact_is_primary: 'yes',
        contact_email_labels: 'work; billing',
      },
      {
        // blank party_type defaults to customer
        legal_name: `Default Type ${tag}`,
        contact_name: 'Ram Karki',
        contact_emails: `ram-${tag}@example.com`,
      },
      {
        party_type: 'vendor',
        legal_name: `Vendor ${tag}`,
        kind: 'proprietor',
        pan_vat_no: pan2,
        country: 'NP',
        contact_name: 'Vendor Contact',
        contact_emails: `vendor-${tag}@example.com`,
      },
      {
        party_type: 'partner',
        legal_name: `Partner ${tag}`,
        kind: '',
        country: 'IN',
        contact_name: 'Partner Contact',
        contact_emails: `partner-${tag}@example.com`,
        contact_country: 'US',
      },
      {
        party_type: 'customer',
        legal_name: `No Contact ${tag}`,
        contact_emails: `nc-${tag}@example.com`,
      },
      {
        party_type: 'customer',
        legal_name: `Bad Pan ${tag}`,
        pan_vat_no: '123',
        contact_name: 'X',
      },
      {
        party_type: 'vendor',
        legal_name: `Bad Kind ${tag}`,
        kind: 'foreign',
        country: 'NP',
        contact_name: 'Y',
      },
      {
        // same organisation as line 2 (normalised legal_name) with the same email already seen
        party_type: 'vendor',
        legal_name: `Alpha ${tag} Pvt Ltd`,
        contact_name: 'Other Name',
        contact_emails: `accounts-${tag}@example.com`,
      },
      {
        // same organisation as line 2 with a new contact, adding the vendor role (I-2)
        party_type: 'vendor',
        legal_name: `Alpha ${tag} Private Limited`,
        contact_name: 'Vendor Contact',
        contact_emails: `alpha-vendor-${tag}@example.com`,
        contact_is_primary: 'no',
      },
    );
    const before = await partiesOf(a);
    const preview = detailOf((await upload(file)).body);
    expect(preview).toMatchObject({
      kind: 'party',
      status: 'previewed',
      rowCount: 9,
      validCount: 5,
      duplicateCount: 1,
      errorCount: 3,
      createdCount: 0,
      fileName: 'file.csv',
    });
    expect(preview.rows.map((r) => r.status)).toEqual([
      'valid',
      'valid',
      'valid',
      'valid',
      'error',
      'error',
      'error',
      'duplicate',
      'valid',
    ]);
    expect(preview.rows[4]!.issues.map((i) => i.column)).toContain('contact_name');
    expect(preview.rows[5]!.issues.map((i) => i.column)).toContain('pan_vat_no');
    expect(preview.rows[6]!.issues.map((i) => i.column)).toContain('kind');
    expect(preview.rows[7]!.issues[0]!.message).toMatch(/Same email as line 2/);
    expect(preview.rows.every((r) => !('values' in r))).toBe(true);
    expect(await partiesOf(a), 'a preview writes no parties').toBe(before);

    const done = await commit(preview.id);
    expect(done).toMatchObject({
      status: 'committed',
      rowCount: 9,
      validCount: 0,
      createdCount: 5,
      duplicateCount: 1,
      errorCount: 3,
    });
    expect(await partiesOf(a)).toBe(before + 4);

    // Alpha: one organization, customer + vendor roles and both contacts, with email labels, billing and phones.
    const alphaParties = await ownerPool.query<{ id: string }>(
      'SELECT id FROM app.parties WHERE tenant_id = $1 AND legal_name = $2',
      [a.tenantId, `Alpha ${tag} Pvt. Ltd.`],
    );
    expect(alphaParties.rows).toHaveLength(1);
    const alphaId = alphaParties.rows[0]!.id;
    const alpha = await ownerPool.query<{
      code: string;
      legal_name: string;
      website: string | null;
      pan_vat_no: string | null;
      industry: string | null;
      kind: string;
      vat_registered: boolean;
      address_line: string | null;
      address_city: string | null;
      country: string;
      default_currency: string | null;
    }>(
      `SELECT code, legal_name, website, pan_vat_no, industry, kind, vat_registered,
              address_line, address_city, country, default_currency
         FROM app.parties WHERE tenant_id = $1 AND id = $2`,
      [a.tenantId, alphaId],
    );
    expect(alpha.rows[0]).toMatchObject({
      legal_name: `Alpha ${tag} Pvt. Ltd.`,
      website: 'https://example.com/',
      pan_vat_no: pan1,
      industry: 'Retail',
      kind: 'company',
      vat_registered: true,
      address_line: 'Road 1',
      address_city: 'Kathmandu',
      country: 'NP',
      default_currency: 'NPR',
    });
    expect(alpha.rows[0]!.code).toMatch(/^PTY-/);
    const alphaRoles = await ownerPool.query<{ role: string }>(
      'SELECT role FROM app.party_roles WHERE tenant_id = $1 AND party_id = $2 ORDER BY role',
      [a.tenantId, alphaId],
    );
    expect(alphaRoles.rows.map((r) => r.role)).toEqual(['customer', 'vendor']);
    expect(
      await count('SELECT count(*) AS n FROM app.customers WHERE tenant_id = $1 AND id = $2', [
        a.tenantId,
        alphaId,
      ]),
    ).toBe(1);
    expect(
      await count('SELECT count(*) AS n FROM app.vendors WHERE tenant_id = $1 AND id = $2', [
        a.tenantId,
        alphaId,
      ]),
    ).toBe(1);
    const alphaContacts = await ownerPool.query<{
      id: string;
      full_name: string;
      title: string | null;
      email_norm: string | null;
      country: string;
      is_primary: boolean;
      receives_billing: boolean;
      receives_procurement: boolean;
      portal_contact: boolean;
    }>(
      `SELECT id, full_name, title, email_norm, country, is_primary, receives_billing,
              receives_procurement, portal_contact
         FROM app.party_contacts
        WHERE tenant_id = $1 AND party_id = $2 ORDER BY full_name`,
      [a.tenantId, alphaId],
    );
    expect(alphaContacts.rows).toHaveLength(2);
    const sitaContact = alphaContacts.rows.find((c) => c.full_name === 'Sita Sharma')!;
    expect(sitaContact).toMatchObject({
      title: 'Accounts Manager',
      email_norm: `accounts-${tag}@example.com`,
      country: 'NP',
      is_primary: true,
      receives_billing: true,
      receives_procurement: false,
      portal_contact: false,
    });
    const emails = await ownerPool.query<{
      email_norm: string;
      label: string | null;
      is_primary: boolean;
    }>(
      `SELECT email_norm, label, is_primary FROM app.party_contact_emails
        WHERE tenant_id = $1 AND contact_id = $2 ORDER BY sort_order`,
      [a.tenantId, sitaContact.id],
    );
    expect(emails.rows).toEqual([
      { email_norm: `accounts-${tag}@example.com`, label: 'work', is_primary: true },
      { email_norm: `billing-${tag}@example.com`, label: 'billing', is_primary: false },
    ]);
    const phones = await ownerPool.query<{
      e164: string;
      label: string | null;
      is_primary: boolean;
    }>(
      `SELECT e164, label, is_primary FROM app.party_contact_phones
        WHERE tenant_id = $1 AND contact_id = $2 ORDER BY sort_order`,
      [a.tenantId, sitaContact.id],
    );
    expect(phones.rows).toEqual([
      { e164: '+9779812345678', label: 'mobile', is_primary: true },
      { e164: '+97714123456', label: 'landline', is_primary: false },
    ]);
    const vendorContact = alphaContacts.rows.find((c) => c.full_name === 'Vendor Contact')!;
    expect(vendorContact).toMatchObject({
      is_primary: false,
      receives_billing: false,
      email_norm: `alpha-vendor-${tag}@example.com`,
    });

    // Blank party_type -> customer; Q-3/Q-4 defaults; no kind/vat/industry required.
    const defaultType = await ownerPool.query<{
      legal_name: string;
      kind: string;
      country: string;
      default_currency: string;
      vat_registered: boolean;
      website: string | null;
      industry: string | null;
    }>(
      `SELECT legal_name, kind, country, default_currency, vat_registered, website, industry
         FROM app.parties WHERE tenant_id = $1 AND legal_name = $2`,
      [a.tenantId, `Default Type ${tag}`],
    );
    expect(defaultType.rows[0]).toEqual({
      legal_name: `Default Type ${tag}`,
      kind: 'company',
      country: 'NP',
      default_currency: 'NPR',
      vat_registered: false,
      website: null,
      industry: null,
    });

    // Vendor-only organisation: vendor role and profile, proprietor kind, no customer profile.
    const vendorParty = await ownerPool.query<{ id: string; kind: string }>(
      'SELECT id, kind FROM app.parties WHERE tenant_id = $1 AND legal_name = $2',
      [a.tenantId, `Vendor ${tag}`],
    );
    expect(vendorParty.rows[0]!.kind).toBe('proprietor');
    expect(
      await count('SELECT count(*) AS n FROM app.vendors WHERE tenant_id = $1 AND id = $2', [
        a.tenantId,
        vendorParty.rows[0]!.id,
      ]),
    ).toBe(1);
    expect(
      await count('SELECT count(*) AS n FROM app.customers WHERE tenant_id = $1 AND id = $2', [
        a.tenantId,
        vendorParty.rows[0]!.id,
      ]),
    ).toBe(0);

    // Partner row: country IN derives kind foreign and INR; contact keeps its own country US; no role profile.
    const partnerParty = await ownerPool.query<{
      id: string;
      kind: string;
      country: string;
      default_currency: string;
    }>(
      `SELECT id, kind, country, default_currency FROM app.parties
        WHERE tenant_id = $1 AND legal_name = $2`,
      [a.tenantId, `Partner ${tag}`],
    );
    expect(partnerParty.rows[0]).toMatchObject({
      kind: 'foreign',
      country: 'IN',
      default_currency: 'INR',
    });
    const partnerId = partnerParty.rows[0]!.id;
    expect(await count('SELECT count(*) AS n FROM app.customers WHERE id = $1', [partnerId])).toBe(
      0,
    );
    expect(await count('SELECT count(*) AS n FROM app.vendors WHERE id = $1', [partnerId])).toBe(0);
    expect(
      await count(
        `SELECT count(*) AS n FROM app.party_contacts WHERE tenant_id = $1 AND party_id = $2 AND country = 'US'`,
        [a.tenantId, partnerId],
      ),
    ).toBe(1);

    // Committing the same committed batch again returns the same result without writing again.
    const again = detailOf((await request(baseUrl).post(`/v1/imports/${preview.id}/commit`)).body);
    expect(again).toMatchObject({ status: 'committed', createdCount: 5 });
    expect(await partiesOf(a)).toBe(before + 4);
  });
});

// ---------------------------------------------------------------------------------------------- existing orgs / I-2

describe('existing organizations, roles and contacts', () => {
  it('matches exact normalised legal_name across party types and attaches the role and new contact to the same party (I-2)', async () => {
    as('founder');
    const tag = uniq();
    const existing = await createExistingParty({
      legalName: `Shared Role ${tag} Pvt. Ltd.`,
      roles: ['customer'],
    });
    const file = csv({
      party_type: 'vendor',
      legal_name: `Shared Role ${tag} Private Limited`,
      kind: 'company',
      country: 'NP',
      contact_name: 'Ram Karki',
      contact_emails: `ram-${tag}@example.com`,
      contact_is_primary: 'yes',
    });
    const before = await partiesOf(a);
    const preview = detailOf((await upload(file)).body);
    expect(preview).toMatchObject({ kind: 'vendor', validCount: 1, duplicateCount: 0 });
    expect(
      preview.rows[0]!.nearMatches?.some((match) => match.partyId === existing.id) ?? false,
      'the exact match is not also offered as a near match',
    ).toBe(false);
    const done = await commit(preview.id);
    expect(done).toMatchObject({ createdCount: 1 });
    expect(done.rows[0]!.recordId).toBe(existing.id);
    expect(await partiesOf(a), 'no new party for the same organisation').toBe(before);
    const roles = await ownerPool.query<{ role: string }>(
      'SELECT role FROM app.party_roles WHERE tenant_id = $1 AND party_id = $2 ORDER BY role',
      [a.tenantId, existing.id],
    );
    expect(roles.rows.map((r) => r.role)).toEqual(['customer', 'vendor']);
    expect(
      await count('SELECT count(*) AS n FROM app.vendors WHERE tenant_id = $1 AND id = $2', [
        a.tenantId,
        existing.id,
      ]),
    ).toBe(1);
    const contacts = await ownerPool.query<{ full_name: string; is_primary: boolean }>(
      `SELECT full_name, is_primary FROM app.party_contacts
        WHERE tenant_id = $1 AND party_id = $2 ORDER BY full_name`,
      [a.tenantId, existing.id],
    );
    expect(contacts.rows).toEqual([
      { full_name: 'Ram Karki', is_primary: false },
      { full_name: 'Sita Sharma', is_primary: true },
    ]);

    // Re-uploading the same row is duplicate (same contact email already on the party) and creates nothing.
    const again = detailOf((await upload(file)).body);
    expect(again.rows[0]!.status).toBe('duplicate');
    const againDone = await commit(again.id);
    expect(againDone.createdCount).toBe(0);
    expect(await partiesOf(a)).toBe(before);
  });

  it('rejects a second contact_is_primary=yes for the same organisation in one file and a blank contact_name', async () => {
    const tag = uniq();
    const file = csv(
      {
        legal_name: `Primary ${tag}`,
        contact_name: 'Sita',
        contact_emails: `sita-${tag}@example.com`,
        contact_is_primary: 'yes',
      },
      {
        party_type: 'vendor',
        legal_name: `Primary ${tag} Pvt. Ltd.`,
        contact_name: 'Ram',
        contact_emails: `ram-${tag}@example.com`,
        contact_is_primary: 'yes',
      },
      { legal_name: `Blank ${tag}`, contact_name: '', contact_emails: `blank-${tag}@example.com` },
    );
    const preview = detailOf((await upload(file)).body);
    expect(preview.rows.map((r) => r.status)).toEqual(['valid', 'error', 'error']);
    expect(preview.rows[1]!.issues[0]!.column).toBe('contact_is_primary');
    expect(preview.rows[1]!.issues[0]!.message).toMatch(
      /only one contact per organization can be primary/i,
    );
    expect(preview.rows[2]!.issues.map((i) => i.column)).toContain('contact_name');
  });
});

// ---------------------------------------------------------------------------------------------- Q-7 near matches

describe('Q-7 near matches and row resolution', () => {
  it('propagates a near-match choice across same-org siblings including Ltd/Limited and PAN/blank-PAN rows', async () => {
    as('founder');
    const tag = uniq();
    const existing = await createExistingParty({
      legalName: `Shared Sibling Existing ${tag}`,
      roles: ['customer'],
      panVatNo: newPan(),
      contact: contactOf({
        fullName: 'Seed Contact',
        emails: [{ email: `seed-${tag}@sibling.example`, label: 'work', isPrimary: true }],
      }),
    });
    const file = csv(
      {
        party_type: 'customer',
        legal_name: `Apex Group ${tag} Pvt. Ltd.`,
        contact_name: 'First Sibling',
        contact_emails: `first-${tag}@gmail.com`,
      },
      {
        party_type: 'vendor',
        legal_name: `Apex Group ${tag} Private Limited`,
        pan_vat_no: newPan(),
        contact_name: 'Second Sibling',
        contact_emails: `second-${tag}@sibling.example`,
      },
    );
    const preview = detailOf((await upload(file)).body);
    expect(preview.rows[0]!.groupLine).toBe(2);
    expect(preview.rows[1]!.groupLine).toBe(2);
    expect(preview.rows[0]!.nearMatches ?? []).toEqual([]);
    expect(preview.rows[1]!.nearMatches).toEqual([
      expect.objectContaining({ partyId: existing.id, reason: 'same_email_domain' }),
    ]);

    const resolved = await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 3, resolution: 'attach', targetPartyId: existing.id });
    expect(resolved.status).toBe(200);
    const updatedRows = detailOf(resolved.body).rows;
    expect(updatedRows[0]).toMatchObject({ resolution: 'attach', targetPartyId: existing.id });
    expect(updatedRows[1]).toMatchObject({ resolution: 'attach', targetPartyId: existing.id });
  });

  it('surfaces nearMatches in preview, persists attach/new choices and attaches role/contacts without merging UUIDs', async () => {
    as('founder');
    const tag = uniq();
    const existing = await createExistingParty({
      legalName: `Everest Trading ${tag} Pvt. Ltd.`,
      roles: ['customer'],
      panVatNo: newPan(),
      contact: contactOf({
        fullName: 'Sita Sharma',
        emails: [{ email: `sita-${tag}@shared.example`, label: 'work', isPrimary: true }],
      }),
    });
    const file = csv(
      {
        party_type: 'vendor',
        legal_name: `Himalayan Supplies ${tag}`,
        contact_name: 'Ram Karki',
        contact_emails: `ram-${tag}@shared.example`,
        contact_is_primary: 'yes',
      },
      {
        party_type: 'customer',
        legal_name: `Everest Trading ${tag} Private Limited`,
        contact_name: 'Gita Rai',
        contact_emails: `gita-${tag}@new.example`,
      },
      {
        party_type: 'customer',
        legal_name: `No Contact ${tag}`,
        contact_emails: `nc-${tag}@example.com`,
      },
    );
    const before = await partiesOf(a);
    const preview = detailOf((await upload(file)).body);
    expect(preview.rows.map((r) => r.status)).toEqual(['valid', 'valid', 'error']);
    expect(preview.rows[0]!.nearMatches).toEqual([
      expect.objectContaining({ partyId: existing.id, reason: 'same_email_domain' }),
    ]);
    expect(preview.rows[0]!.groupLine).toBe(2);
    expect(preview.rows[1]!.groupLine).toBe(3);
    expect(preview.rows[0]!.fields).toMatchObject({
      party_type: 'vendor',
      contact_name: 'Ram Karki',
    });
    expect(Object.keys(preview.rows[0]!.fields ?? {}).some((k) => k.startsWith('__'))).toBe(false);
    expect(preview.rows[1]!.nearMatches ?? []).toEqual([]);
    expect(preview.rows[1]!.resolution).toBeUndefined();

    // Invalid resolution bodies and unknown lines/targets are refused.
    const noTarget = await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 2, resolution: 'attach' });
    expect(noTarget.status).toBe(400);
    const badLine = await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 99, resolution: 'new' });
    expect(badLine.status).toBe(400);
    const errorRow = await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 4, resolution: 'new' });
    expect(errorRow.status).toBe(409);
    const missingTarget = await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 2, resolution: 'attach', targetPartyId: randomUUID() });
    expect(missingTarget.status).toBe(404);

    // Attach line 2 to the near-matched party; line 3 (exact normalised name) attaches to the same party.
    const resolved = await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 2, resolution: 'attach', targetPartyId: existing.id });
    expect(resolved.status).toBe(200);
    expect(detailOf(resolved.body).rows[0]).toMatchObject({
      resolution: 'attach',
      targetPartyId: existing.id,
    });
    expect(detailOf(resolved.body).rows[1]!.resolution).toBeUndefined();
    const read = detailOf((await request(baseUrl).get(`/v1/imports/${preview.id}`)).body);
    expect(read.rows[0]).toMatchObject({ resolution: 'attach', targetPartyId: existing.id });

    // Switch to `new`, then back to `attach` (the last choice wins and is stored).
    const asNew = await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 2, resolution: 'new' });
    expect(asNew.status).toBe(200);
    expect(detailOf(asNew.body).rows[0]!.resolution).toBe('new');
    expect(detailOf(asNew.body).rows[0]!.targetPartyId).toBeUndefined();
    await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 2, resolution: 'attach', targetPartyId: existing.id })
      .expect(200);

    const done = await commit(preview.id);
    expect(done).toMatchObject({ createdCount: 2, errorCount: 1 });
    expect(done.rows[0]!.recordId).toBe(existing.id);
    expect(done.rows[1]!.recordId).toBe(existing.id);
    expect(await partiesOf(a), 'attach creates no new party').toBe(before);
    const roles = await ownerPool.query<{ role: string }>(
      'SELECT role FROM app.party_roles WHERE tenant_id = $1 AND party_id = $2 ORDER BY role',
      [a.tenantId, existing.id],
    );
    expect(roles.rows.map((r) => r.role)).toEqual(['customer', 'vendor']);
    expect(
      await count(
        'SELECT count(*) AS n FROM app.party_contacts WHERE tenant_id = $1 AND party_id = $2',
        [a.tenantId, existing.id],
      ),
    ).toBe(3);
    // Pre-existing primary contact stays primary; attached contacts are not primary.
    const primaries = ownerPool.query<{ full_name: string }>(
      `SELECT full_name FROM app.party_contacts
        WHERE tenant_id = $1 AND party_id = $2 AND is_primary`,
      [a.tenantId, existing.id],
    );
    expect((await primaries).rows).toEqual([{ full_name: 'Sita Sharma' }]);

    // Resolution after commit is refused.
    const afterCommit = await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 2, resolution: 'new' });
    expect(afterCommit.status).toBe(409);
  });

  it('resolution new creates a new party even when a near match exists', async () => {
    as('founder');
    const tag = uniq();
    await createExistingParty({
      legalName: `Near Existing ${tag}`,
      contact: contactOf({
        fullName: 'Sita Sharma',
        emails: [{ email: `sita-${tag}@domain.example`, label: 'work', isPrimary: true }],
      }),
    });
    const preview = detailOf(
      (
        await upload(
          csv({
            party_type: 'partner',
            legal_name: `Near New ${tag}`,
            contact_name: 'Ram Karki',
            contact_emails: `ram-${tag}@domain.example`,
          }),
        )
      ).body,
    );
    expect(preview.rows[0]!.nearMatches?.length).toBeGreaterThan(0);
    await request(baseUrl)
      .post(`/v1/imports/${preview.id}/resolution`)
      .send({ line: 2, resolution: 'new' })
      .expect(200);
    const before = await partiesOf(a);
    const done = await commit(preview.id);
    expect(done).toMatchObject({ createdCount: 1 });
    expect(await partiesOf(a)).toBe(before + 1);
    expect(done.rows[0]!.recordId).toBeDefined();
  });
});

// ---------------------------------------------------------------------------------------------- xlsx / ods / aliases

describe('master schema across xlsx, ods and legacy aliases', () => {
  it('reads and commits the same 19 columns from an .xlsx workbook (customer, vendor, partner rows)', async () => {
    const tag = uniq();
    const rows: string[][] = [
      [...PARTY_IMPORT_COLUMNS],
      PARTY_IMPORT_COLUMNS.map((column) => {
        const cells: Cells = {
          party_type: 'customer',
          legal_name: `Xlsx Customer ${tag}`,
          pan_vat_no: newPan(),
          kind: 'company',
          contact_name: 'Sita Sharma',
          contact_emails: `xlsx-c-${tag}@example.com`,
          contact_email_labels: 'billing',
          contact_is_primary: 'yes',
        };
        return cells[column] ?? '';
      }),
      PARTY_IMPORT_COLUMNS.map((column) => {
        const cells: Cells = {
          party_type: 'partner',
          legal_name: `Xlsx Partner ${tag}`,
          kind: '',
          country: 'US',
          contact_name: 'Ann Lee',
          contact_emails: `xlsx-p-${tag}@example.com`,
          contact_phone_labels: '',
        };
        return cells[column] ?? '';
      }),
    ];
    const preview = detailOf((await upload(await xlsxFile(rows), 'parties.xlsx')).body);
    expect(preview).toMatchObject({ kind: 'party', validCount: 2 });
    const done = await commit(preview.id);
    expect(done).toMatchObject({ createdCount: 2 });
    const created = await ownerPool.query<{ legal_name: string; kind: string; country: string }>(
      `SELECT legal_name, kind, country FROM app.parties
        WHERE tenant_id = $1 AND legal_name LIKE $2 ORDER BY legal_name`,
      [a.tenantId, `% ${tag}`],
    );
    expect(created.rows).toEqual(
      expect.arrayContaining([
        { legal_name: `Xlsx Customer ${tag}`, kind: 'company', country: 'NP' },
        { legal_name: `Xlsx Partner ${tag}`, kind: 'foreign', country: 'US' },
      ]),
    );
  });

  it('reads and commits the master schema from an .ods spreadsheet', async () => {
    const tag = uniq();
    const rows: string[][] = [
      [...PARTY_IMPORT_COLUMNS],
      PARTY_IMPORT_COLUMNS.map((column) => {
        const cells: Cells = {
          party_type: 'vendor',
          legal_name: `Ods Vendor ${tag}`,
          kind: 'company',
          contact_name: 'Vendor Contact',
          contact_emails: `ods-${tag}@example.com`,
        };
        return cells[column] ?? '';
      }),
    ];
    const preview = detailOf((await upload(odsFile(rows), 'parties.ods')).body);
    expect(preview).toMatchObject({ kind: 'vendor', validCount: 1 });
    const done = await commit(preview.id);
    expect(done).toMatchObject({ createdCount: 1 });
    expect(
      await count(
        'SELECT count(*) AS n FROM app.parties WHERE tenant_id = $1 AND legal_name = $2',
        [a.tenantId, `Ods Vendor ${tag}`],
      ),
    ).toBe(1);
  });

  it('accepts legacy column aliases pan, address_country, contact_email and contact_phone', async () => {
    const tag = uniq();
    const pan = newPan();
    const legacy = `legal_name,contact_name,pan,address_country,contact_email,contact_phone,contact_email_labels,contact_phone_labels\r\n`;
    const file = `${legacy}${csvCell(`Alias ${tag}`)},${csvCell('Alias Contact')},${csvCell(pan)},${csvCell('US')},${csvCell(`alias-${tag}@example.com`)},${csvCell('+1 4155552671')},${csvCell('billing')},${csvCell('mobile')}\r\n`;
    const preview = detailOf((await upload(file)).body);
    expect(preview).toMatchObject({ kind: 'customer', validCount: 1 });
    const done = await commit(preview.id);
    expect(done).toMatchObject({ createdCount: 1 });
    const created = await ownerPool.query<{
      legal_name: string;
      pan_vat_no: string | null;
      country: string;
      kind: string;
      default_currency: string;
    }>(
      `SELECT legal_name, pan_vat_no, country, kind, default_currency
         FROM app.parties WHERE tenant_id = $1 AND legal_name = $2`,
      [a.tenantId, `Alias ${tag}`],
    );
    expect(created.rows[0]).toEqual({
      legal_name: `Alias ${tag}`,
      pan_vat_no: pan,
      country: 'US',
      kind: 'foreign',
      default_currency: 'USD',
    });
    expect(
      await count(
        `SELECT count(*) AS n FROM app.party_contacts c
           JOIN app.party_contact_phones p ON p.contact_id = c.id
           JOIN app.party_contact_emails e ON e.contact_id = c.id
          WHERE c.tenant_id = $1 AND c.full_name = 'Alias Contact'
            AND p.e164 = '+14155552671' AND e.label = 'billing'`,
        [a.tenantId],
      ),
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------- security / errors

describe('security, malformed uploads and tenancy', () => {
  it('refuses a formula-injection cell, in free-text columns, and never stores it', async () => {
    const tag = uniq();
    const file = csv(
      {
        party_type: 'customer',
        legal_name: '=HYPERLINK("http://evil.example","x")',
        contact_name: 'Sita',
      },
      {
        party_type: 'customer',
        legal_name: `Formula Contact ${tag}`,
        contact_name: '+CMD()',
      },
      {
        party_type: 'customer',
        legal_name: `Formula Address ${tag}`,
        address_line: '=1+1',
        address_city: 'Kathmandu',
        contact_name: 'Ram',
      },
    );
    const preview = detailOf((await upload(file)).body);
    expect(preview.rows.map((r) => r.status)).toEqual(['error', 'error', 'error']);
    expect(preview.rows[0]!.issues.map((i) => i.column)).toContain('legal_name');
    expect(preview.rows[1]!.issues.map((i) => i.column)).toContain('contact_name');
    expect(preview.rows[2]!.issues.map((i) => i.column)).toContain('address_line');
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
      row({ party_type: 'customer', legal_name: `N${i}`, contact_name: 'C' }),
    ).join('\n');
    expect((await upload(`${HEADER}\n${rows}\n`)).status).toBe(400);
    const big = await upload(
      `${HEADER}\r\n${row({ party_type: 'customer', legal_name: 'x'.repeat(2 * 1024 * 1024), contact_name: 'C' })}\r\n`,
    );
    expect(big.status).toBe(413);
    const wrongType = await request(baseUrl)
      .post('/v1/imports')
      .set('Content-Type', 'application/json')
      .send({ csv: 'x' });
    expect(wrongType.status).toBe(415);
    const nul = await upload(
      `${HEADER}\n${row({ party_type: 'customer', legal_name: 'Acme\u0000Co', contact_name: 'C' })}\n`,
    );
    expect(nul.status).toBe(400);
    const latin1 = await upload(
      Buffer.from(
        `${HEADER}\n${row({ party_type: 'customer', legal_name: 'Café', contact_name: 'C' })}\n`,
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

  it('does not copy uploaded rows into the audit log, only the counts', async () => {
    const tag = uniq();
    const batch = detailOf(
      (
        await upload(
          csv({
            party_type: 'customer',
            legal_name: `Audit ${tag}`,
            contact_name: 'Sita',
            contact_emails: `audit-${tag}@example.com`,
          }),
        )
      ).body,
    );
    const { rows } = await ownerPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND (before::text LIKE $2 OR after::text LIKE $2 OR meta::text LIKE $2)`,
      [a.tenantId, `%audit-${tag}@example.com%`],
    );
    expect(Number(rows[0]!.n)).toBe(0);
    expect(
      await count(
        `SELECT count(*) AS n FROM audit.audit_events
          WHERE tenant_id = $1 AND entity_id = $2 AND action = 'party_import.previewed'`,
        [a.tenantId, batch.id],
      ),
    ).toBe(1);
  });

  it("does not match, reveal or touch another tenant's PAN and scopes reads to the acting entity", async () => {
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
    const bBefore = await partiesOf(b);
    as('founder');
    const inA = detailOf((await upload(file)).body);
    expect(inA).toMatchObject({ validCount: 1, duplicateCount: 0 });
    expect(JSON.stringify(inA)).not.toContain(b.tenantId);
    await commit(inA.id);
    expect(await partiesOf(b)).toBe(bBefore);
    expect(await count('SELECT count(*) AS n FROM app.parties WHERE pan_vat_no = $1', [pan])).toBe(
      2,
    );
    as('founder', b.organizationId, b);
    expect((await request(baseUrl).get(`/v1/imports/${inA.id}`)).status).toBe(404);
    expect((await request(baseUrl).post(`/v1/imports/${inA.id}/commit`)).status).toBe(404);
    as('founder', entityA2);
    expect((await request(baseUrl).get(`/v1/imports/${inA.id}`)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------- who may import

describe('who may import, role grants and the record', () => {
  it('requires each role write grant: single-type and mixed files, read and commit', async () => {
    const tag = uniq();
    const customerOnly = csv({
      party_type: 'customer',
      legal_name: `Authz Customer ${tag}`,
      contact_name: 'Sita',
    });
    const vendorOnly = csv({
      party_type: 'vendor',
      legal_name: `Authz Vendor ${tag}`,
      contact_name: 'Ram',
    });
    const partnerOnly = csv({
      party_type: 'partner',
      legal_name: `Authz Partner ${tag}`,
      contact_name: 'Gita',
    });
    // Sales holds customer.write + partners.write, not vendor.write; procurement the reverse for customers.
    as('procurement');
    expect((await upload(customerOnly)).status).toBe(403);
    expect((await upload(partnerOnly)).status).toBe(201);
    as('sales');
    expect((await upload(vendorOnly)).status).toBe(403);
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

    // A customer + partner file is allowed for sales (both grants) and carried as batch kind `party`.
    const customerPartner = csv(
      { party_type: 'customer', legal_name: `Authz CP C ${tag}`, contact_name: 'Sita' },
      { party_type: 'partner', legal_name: `Authz CP P ${tag}`, contact_name: 'Ram' },
    );
    as('sales');
    const cpPreview = detailOf((await upload(customerPartner)).body);
    expect(cpPreview).toMatchObject({ kind: 'party', validCount: 2 });
    expect((await request(baseUrl).post(`/v1/imports/${cpPreview.id}/commit`)).status).toBe(200);

    // A customer + vendor file needs both customer.write and vendor.write: neither single side may start or use it.
    const mixed = csv(
      { party_type: 'customer', legal_name: `Authz Mixed C ${tag}`, contact_name: 'Sita' },
      { party_type: 'vendor', legal_name: `Authz Mixed V ${tag}`, contact_name: 'Ram' },
    );
    as('sales');
    expect((await upload(mixed)).status).toBe(403);
    as('procurement');
    expect((await upload(mixed)).status).toBe(403);
    as('founder');
    const preview = detailOf((await upload(mixed)).body);
    expect(preview).toMatchObject({ kind: 'party', validCount: 2 });
    as('sales');
    expect((await request(baseUrl).get(`/v1/imports/${preview.id}`)).status).toBe(403);
    expect((await request(baseUrl).post(`/v1/imports/${preview.id}/commit`)).status).toBe(403);
    as('procurement');
    expect((await request(baseUrl).get(`/v1/imports/${preview.id}`)).status).toBe(403);
    as('founder');
    expect((await request(baseUrl).post(`/v1/imports/${preview.id}/commit`)).status).toBe(200);

    // Portal callers are never staff and may not import.
    asPortal(randomUUID());
    expect((await upload(customerOnly)).status).toBe(403);
    expect((await request(baseUrl).get('/v1/imports')).status).toBe(403);
    expect((await request(baseUrl).get(`/v1/imports/${preview.id}`)).status).toBe(403);
  });

  it('lists the newest batches without their rows, filtered by kind and the caller grants', async () => {
    as('founder');
    const batch = detailOf(
      (
        await upload(
          csv({
            party_type: 'partner',
            legal_name: `List Partner ${uniq()}`,
            contact_name: 'Sita',
          }),
        )
      ).body,
    );
    const list = (await request(baseUrl).get('/v1/imports')).body as Record<string, unknown>[];
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((entry) => !('rows' in entry))).toBe(true);
    expect(PartyImportBatchSchema.parse(list.find((entry) => entry.id === batch.id)).kind).toBe(
      'partner',
    );
    const partnerList = (await request(baseUrl).get('/v1/imports?kind=partner')).body as unknown[];
    expect(partnerList.map((x) => PartyImportBatchSchema.parse(x).kind)).toEqual(
      partnerList.map(() => 'partner'),
    );
    // A user without any write grant cannot list any batch.
    asPortal(randomUUID());
    expect((await request(baseUrl).get('/v1/imports')).status).toBe(403);
  });

  it('keeps a committed batch final in the database', async () => {
    as('founder');
    const preview = detailOf(
      (
        await upload(
          csv({ party_type: 'customer', legal_name: `Final ${uniq()}`, contact_name: 'Sita' }),
        )
      ).body,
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
          csv({ party_type: 'customer', legal_name: `${name} ${uniq()}`, contact_name: 'Sita' }),
        )
      ).body,
    );

  it('expires a stale previewed batch, clears rows, keeps young/committed batches, and repeats safely', async () => {
    as('founder');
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
        `SELECT count(*) AS n FROM audit.audit_events
          WHERE tenant_id = $1 AND entity_id = $2 AND action = 'party_import.expired'`,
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
