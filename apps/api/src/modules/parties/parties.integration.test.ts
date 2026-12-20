// Integration tests of the unified parties API on a real Postgres (Testcontainers; needs Docker).
// Real: every migration as bos_owner, queries through the injected DB, the controller behind the production body
// parser and error filter, all four services, NumberingService, withTx and the audit triggers. Faked: the request
// context (PartiesCaller) and authz.assert, which still runs the real pure can() on a fake principal.
// Run: pnpm --filter @bos/api exec vitest run src/modules/parties
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  PARTY_ACTIONS,
  PartyContactDtoSchema,
  PartyDtoSchema,
  PartyReadinessDtoSchema,
  type PartyDto,
  type PartyNearMatch,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  customers,
  organizations,
  partyAliases,
  partyContactEmails,
  partyContacts,
  vendors,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { fiscalYearOf } from '@bos/locale';
import { ConflictException, ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { can } from '../../platform/authz/can';
import type { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { PartyContactsService } from './party-contacts.service';
import { PartyReadinessService } from './party-readiness.service';
import { PartyRolesService } from './party-roles.service';
import { PartiesController } from './parties.controller';
import { PartiesService } from './parties.service';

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
let readinessService: PartyReadinessService;

const now = new Date('2026-12-20T04:00:00Z');

type Tenant = { tenantId: string; organizationId: string; idpOrgId: string; userId: string };
let a: Tenant;
let b: Tenant;
let entityA2: string;
let approverA: string;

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

const asStaff = (
  tenant: Tenant,
  role: RoleKey,
  organizationId = tenant === a ? entityA2 : tenant.organizationId,
): void => {
  current.tenant = tenant;
  current.organizationId = organizationId;
  current.userId = tenant.userId;
  current.grants = grantsOf(role);
  current.orgKind = 'staff';
  current.partyId = null;
};

const asGrants = (
  tenant: Tenant,
  entries: readonly [Permission, Scope][],
  organizationId = tenant === a ? entityA2 : tenant.organizationId,
): void => {
  current.tenant = tenant;
  current.organizationId = organizationId;
  current.userId = tenant.userId;
  current.grants = new Map(entries);
  current.orgKind = 'staff';
  current.partyId = null;
};

const asPortal = (tenant: Tenant, partyId: string): void => {
  asStaff(tenant, 'sales');
  current.grants = new Map<Permission, Scope>([['partners.read', 'customer_org']]);
  current.orgKind = 'customer';
  current.partyId = partyId;
};

const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  tenantId: current.tenant.tenantId,
  organizationId: current.organizationId,
  orgKind: current.orgKind,
  partyId: current.partyId,
  idpOrgId: current.tenant.idpOrgId,
  roles: ['sales'],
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
    const decision = can(principalNow(), action, ref);
    if (!decision.allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
    }
  },
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  const makeTenant = async (code: string): Promise<Tenant> => {
    const t = await createTenantWithEntity(appPool, { code });
    const { userId } = await createStaffUser(appPool, { ...t });
    return { ...t, userId };
  };
  a = await makeTenant('TA');
  b = await makeTenant('TB');

  entityA2 = randomUUID();
  await withTx(db, a, systemActor('test'), (tx) =>
    tx.insert(organizations).values({
      id: entityA2,
      tenantId: a.tenantId,
      organizationId: entityA2,
      code: 'TA2',
      name: 'Second entity',
      legalName: 'Second entity',
    }),
  );
  const secondStaff = await createStaffUser(appPool, { ...a });
  approverA = secondStaff.userId;

  contactsService = new PartyContactsService(
    db,
    authz as unknown as AuthzService,
    caller,
    () => now,
  );
  rolesService = new PartyRolesService(db, authz as unknown as AuthzService, caller, () => now);
  readinessService = new PartyReadinessService(db, authz as unknown as AuthzService, caller);
  partiesService = new PartiesService(
    db,
    new NumberingService(),
    authz as unknown as AuthzService,
    caller,
    rolesService,
    contactsService,
    () => now,
  );

  const moduleRef = await Test.createTestingModule({
    controllers: [PartiesController],
    providers: [
      { provide: PartiesService, useValue: partiesService },
      { provide: PartyRolesService, useValue: rolesService },
      { provide: PartyContactsService, useValue: contactsService },
      { provide: PartyReadinessService, useValue: readinessService },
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

beforeEach(() => {
  asStaff(a, 'sales');
});

// ---------------------------------------------------------------------------------------------- helpers

const tag = (): string => randomUUID().slice(0, 8);

const npMobile = {
  country: 'NP' as const,
  e164: '+9779812345678',
  label: 'mobile' as const,
  isPrimary: true,
};
const usWork = {
  country: 'US' as const,
  e164: '+14155552671',
  label: 'work' as const,
  isPrimary: true,
};

const contactBody = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  fullName: 'Sita Sharma',
  ...over,
});

const partyBody = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  legalName: `Party ${tag()} Pvt. Ltd.`,
  roles: ['customer'],
  contact: contactBody(),
  ...over,
});

const panOf = (): string => String(100_000_000 + Math.floor(Math.random() * 899_999_999));

async function createParty(
  over: Record<string, unknown> = {},
  expectedStatus = 201,
): Promise<PartyDto> {
  const res = await request(baseUrl).post('/v1/parties').send(partyBody(over));
  expect(res.status, JSON.stringify(res.body)).toBe(expectedStatus);
  return PartyDtoSchema.parse(res.body);
}

const errorOf = (body: unknown) => ErrorBodySchema.parse(body).error;

async function addAlias(partyId: string, code: string): Promise<void> {
  await withTx(db, a, systemActor('test'), (tx) =>
    tx.insert(partyAliases).values({
      tenantId: a.tenantId,
      partyId,
      code,
      kind: 'customer_number',
    }),
  );
}

// ---------------------------------------------------------------------------------------------- tests

describe('schema', () => {
  it('has the unified party tables in the migrated database', async () => {
    const tables = await ownerPool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'app'
          AND table_name IN ('parties','party_roles','party_aliases','party_contacts',
                             'party_contact_phones','party_contact_emails')
        ORDER BY table_name`,
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      'parties',
      'party_aliases',
      'party_contact_emails',
      'party_contact_phones',
      'party_contacts',
      'party_roles',
    ]);
  });
});

describe('create a party', () => {
  it('creates the organization, role profile and first contact, numbers from the default entity and audits under the acting one', async () => {
    asStaff(a, 'sales');
    const legalName = `Himalayan Construction ${tag()} Pvt. Ltd.`;
    const created = await createParty({ legalName });

    expect(created).toMatchObject({
      legalName,
      website: null,
      panVatNo: null,
      industry: null,
      kind: 'company',
      vatRegistered: false,
      addressLine: null,
      addressCity: null,
      country: 'NP',
      defaultCurrency: 'NPR',
      roles: ['customer'],
      aliases: [],
      version: 1,
    });
    expect(created.code).toBe(`PTY-${fiscalYearOf(now)}-00001`);
    expect(created.contacts).toHaveLength(1);
    expect(PartyContactDtoSchema.parse(created.contacts![0])).toMatchObject({
      partyId: created.id,
      fullName: 'Sita Sharma',
      title: null,
      email: null,
      emails: [],
      country: 'NP',
      phones: [],
      isPrimary: true,
      receivesBilling: false,
      receivesProcurement: false,
      portalContact: false,
      removedAt: null,
      version: 1,
    });

    const partyRow = await ownerPool.query<{
      code: string;
      legal_name: string;
      kind: string;
      country: string;
      default_currency: string;
      pan_vat_no: string | null;
    }>(
      `SELECT code, legal_name, kind, country, default_currency, pan_vat_no
         FROM app.parties WHERE tenant_id = $1 AND id = $2`,
      [a.tenantId, created.id],
    );
    expect(partyRow.rows).toEqual([
      {
        code: created.code,
        legal_name: legalName,
        kind: 'company',
        country: 'NP',
        default_currency: 'NPR',
        pan_vat_no: null,
      },
    ]);

    const roleRows = await ownerPool.query<{ role: string }>(
      'SELECT role FROM app.party_roles WHERE tenant_id = $1 AND party_id = $2',
      [a.tenantId, created.id],
    );
    expect(roleRows.rows).toEqual([{ role: 'customer' }]);
    const [customerProfile] = await db.select().from(customers).where(eq(customers.id, created.id));
    expect(customerProfile).toMatchObject({
      id: created.id,
      tenantId: a.tenantId,
      ownerUserId: current.userId,
      relationship: 'prospect',
      version: 1,
    });
    const vendorRows = await ownerPool.query(
      'SELECT id FROM app.vendors WHERE tenant_id = $1 AND id = $2',
      [a.tenantId, created.id],
    );
    expect(vendorRows.rows).toEqual([]);

    const [contactRow] = await db
      .select()
      .from(partyContacts)
      .where(eq(partyContacts.partyId, created.id));
    expect(contactRow).toMatchObject({
      partyId: created.id,
      fullName: 'Sita Sharma',
      emailNorm: null,
      isPrimary: true,
      version: 1,
    });

    // The PTY number came from the DEFAULT entity's series, not the acting entity's.
    const series = await ownerPool.query<{ organization_id: string }>(
      `SELECT organization_id FROM app.number_series WHERE tenant_id = $1 AND key = 'PTY'`,
      [a.tenantId],
    );
    expect(series.rows).toEqual([{ organization_id: a.organizationId }]);

    const audited = await ownerPool.query<{
      entity_type: string;
      organization_id: string;
      actor_id: string;
    }>(
      `SELECT entity_type, organization_id, actor_id FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = $2 ORDER BY id`,
      [a.tenantId, created.id],
    );
    expect(new Set(audited.rows.map((row) => row.entity_type))).toEqual(
      new Set(['parties', 'customers']),
    );
    for (const event of audited.rows) {
      expect(event.organization_id).toBe(entityA2);
      expect(event.actor_id).toBe(current.userId);
    }
  });

  it('derives foreign kind, currency and contact country, and creates the vendor profile', async () => {
    asStaff(a, 'procurement');
    const legalName = `Kathmandu Imports ${tag()}`;
    const res = await request(baseUrl)
      .post('/v1/parties')
      .send({
        legalName,
        roles: ['partner', 'vendor'],
        country: 'IN',
        panVatNo: 'ab-12345',
        industry: 'Trade',
        vatRegistered: true,
        website: 'example.com',
        contact: { fullName: 'Ravi Kumar' },
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const party = PartyDtoSchema.parse(res.body);
    expect(party).toMatchObject({
      kind: 'foreign',
      country: 'IN',
      defaultCurrency: 'INR',
      panVatNo: 'AB-12345',
      website: 'https://example.com/',
      roles: ['vendor', 'partner'],
    });
    expect(party.code).toMatch(new RegExp(`^PTY-${fiscalYearOf(now)}-\\d{5}$`));
    expect(party.contacts?.[0]).toMatchObject({ country: 'IN', isPrimary: true });

    const [vendorProfile] = await db.select().from(vendors).where(eq(vendors.id, party.id));
    expect(vendorProfile).toMatchObject({
      id: party.id,
      tenantId: a.tenantId,
      status: 'draft',
      createdBy: current.userId,
      ownerUserId: current.userId,
      version: 1,
    });
    const noCustomer = await db.select().from(customers).where(eq(customers.id, party.id));
    expect(noCustomer).toEqual([]);
  });

  it('refuses invalid bodies, conflicting kind/country, domestic PAN formats and duplicate PANs', async () => {
    asStaff(a, 'sales');
    const badPan = await request(baseUrl)
      .post('/v1/parties')
      .send(partyBody({ panVatNo: '12345' }));
    expect(badPan.status).toBe(400);

    asStaff(a, 'procurement');
    const badKind = await request(baseUrl)
      .post('/v1/parties')
      .send(partyBody({ roles: ['vendor'], country: 'IN', kind: 'company' }));
    expect(badKind.status).toBe(400);
    expect(errorOf(badKind.body).message).toMatch(/outside Nepal must have kind foreign/);

    const halfAddress = await request(baseUrl)
      .post('/v1/parties')
      .send(partyBody({ roles: ['vendor'], addressLine: 'Ring Road' }));
    expect(halfAddress.status).toBe(400);

    const noContact = await request(baseUrl)
      .post('/v1/parties')
      .send({ legalName: 'No Contact Ltd', roles: ['customer'], contact: {} });
    expect(noContact.status).toBe(400);

    const pan = panOf();
    await request(baseUrl)
      .post('/v1/parties')
      .send(partyBody({ roles: ['vendor'], panVatNo: pan }));
    const duplicate = await request(baseUrl)
      .post('/v1/parties')
      .send(partyBody({ roles: ['vendor'], panVatNo: pan }));
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate.body).code).toBe('duplicate_pan_vat');

    asStaff(a, 'sales');
    const forbidden = await request(baseUrl)
      .post('/v1/parties')
      .send(partyBody({ roles: ['vendor'] }));
    expect(forbidden.status).toBe(403);
    const dual = await request(baseUrl)
      .post('/v1/parties')
      .send(partyBody({ roles: ['customer', 'vendor'] }));
    expect(dual.status).toBe(403);
    asStaff(a, 'founder');
    const allowed = await createParty({ roles: ['customer', 'vendor'] });
    expect(allowed.roles).toEqual(['customer', 'vendor']);
  });
});

describe('list, filters, search and pagination', () => {
  it('lists, filters by role and incomplete, searches names/codes/PAN/aliases and pages with total', async () => {
    asStaff(a, 'founder');
    const group = tag();
    const completePan = panOf();
    const complete = await createParty({
      legalName: `Complete ${group} Pvt. Ltd.`,
      panVatNo: completePan,
      addressLine: 'Durbar Marg 1',
      addressCity: 'Kathmandu',
      defaultCurrency: 'NPR',
      contact: contactBody({
        fullName: 'Sita Complete',
        email: `complete-${group}@example.com`,
        phones: [npMobile],
      }),
    });
    const incomplete = await createParty({
      legalName: `Incomplete ${group} Pvt. Ltd.`,
      roles: ['partner'],
    });
    const vendorParty = await createParty({
      legalName: `Vendor ${group} Pvt. Ltd.`,
      roles: ['vendor'],
    });

    // List row omits contacts.
    const listRes = await request(baseUrl).get('/v1/parties').query({ q: group });
    expect(listRes.status, JSON.stringify(listRes.body)).toBe(200);
    const list = listRes.body as { items: PartyDto[]; total: number };
    expect(list.total).toBe(3);
    expect(list.items.every((item) => !('contacts' in item))).toBe(true);
    expect(list.items.map((item) => item.id).sort()).toEqual(
      [complete.id, incomplete.id, vendorParty.id].sort(),
    );
    for (const item of list.items) PartyDtoSchema.parse(item);

    const byCode = await request(baseUrl).get('/v1/parties').query({ q: complete.code });
    expect((byCode.body as { items: PartyDto[] }).items.map((i) => i.id)).toEqual([complete.id]);

    const byPan = await request(baseUrl).get('/v1/parties').query({ q: completePan.toLowerCase() });
    expect((byPan.body as { items: PartyDto[] }).items.map((i) => i.id)).toEqual([complete.id]);

    const aliasCode = `CUS-LEGACY-${group}`;
    await addAlias(incomplete.id, aliasCode);
    const byAlias = await request(baseUrl).get('/v1/parties').query({ q: aliasCode });
    expect((byAlias.body as { items: PartyDto[] }).items.map((i) => i.id)).toEqual([incomplete.id]);

    const roleFilter = await request(baseUrl)
      .get('/v1/parties')
      .query({ q: group, role: ['partner', 'vendor'] });
    expect((roleFilter.body as { items: PartyDto[]; total: number }).total).toBe(2);
    expect(
      (roleFilter.body as { items: PartyDto[] }).items
        .map((i) => i.roles)
        .flat()
        .sort(),
    ).toEqual(expect.arrayContaining(['partner', 'vendor']));

    const onlyIncomplete = await request(baseUrl)
      .get('/v1/parties')
      .query({ q: group, incomplete: 'true' });
    expect((onlyIncomplete.body as { items: PartyDto[] }).items.map((i) => i.id)).toContain(
      incomplete.id,
    );
    expect((onlyIncomplete.body as { items: PartyDto[] }).items.map((i) => i.id)).not.toContain(
      complete.id,
    );
    const onlyComplete = await request(baseUrl)
      .get('/v1/parties')
      .query({ q: group, incomplete: 'false' });
    expect((onlyComplete.body as { items: PartyDto[] }).items.map((i) => i.id)).toEqual([
      complete.id,
    ]);

    const page = await request(baseUrl).get('/v1/parties').query({ q: group, limit: 1, offset: 1 });
    const paged = page.body as { items: PartyDto[]; total: number };
    expect(paged.items).toHaveLength(1);
    expect(paged.total).toBe(3);

    expect((await request(baseUrl).get('/v1/parties').query({ incomplete: 'maybe' })).status).toBe(
      400,
    );
  });

  it('restricts a portal caller to its own party', async () => {
    asStaff(a, 'founder');
    const own = await createParty();
    const other = await createParty();
    asPortal(a, own.id);
    const res = await request(baseUrl).get('/v1/parties');
    expect(res.status).toBe(200);
    expect((res.body as { items: PartyDto[] }).items.map((item) => item.id)).toEqual([own.id]);
    expect((await request(baseUrl).get(`/v1/parties/${own.id}`)).status).toBe(200);
    expect((await request(baseUrl).get(`/v1/parties/${other.id}`)).status).toBe(404);
  });
});

describe('party detail and identity update (R-3)', () => {
  it('returns contacts with phones and emails on detail and 404s across tenants', async () => {
    asStaff(a, 'sales');
    const party = await createParty({
      legalName: `Detail ${tag()} Pvt. Ltd.`,
      contact: contactBody({
        fullName: 'Sita Sharma',
        email: `sita-${tag()}@example.com`,
        phones: [npMobile, { ...usWork, isPrimary: false }],
      }),
    });
    const res = await request(baseUrl).get(`/v1/parties/${party.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const detail = PartyDtoSchema.parse(res.body);
    expect(detail.id).toBe(party.id);
    expect(detail.contacts).toHaveLength(1);
    const detailContact = detail.contacts?.[0];
    expect(detailContact).toMatchObject({ fullName: 'Sita Sharma', isPrimary: true });
    expect(detailContact?.email).toMatch(/@example\.com$/);
    expect(detailContact?.phones).toEqual([
      expect.objectContaining({ e164: '+9779812345678', isPrimary: true }),
      expect.objectContaining({ e164: '+14155552671', isPrimary: false }),
    ]);
    expect(detailContact?.emails).toHaveLength(1);

    asStaff(b, 'sales');
    expect((await request(baseUrl).get(`/v1/parties/${party.id}`)).status).toBe(404);
    expect((await request(baseUrl).get(`/v1/parties/${randomUUID()}`)).status).toBe(404);
  });

  it('updates identity for a role owner, checks version, PAN conflicts and paired address', async () => {
    asStaff(a, 'sales');
    const party = await createParty({ legalName: `Before ${tag()} Pvt. Ltd.` });
    const newPan = panOf();

    const patch = await request(baseUrl)
      .patch(`/v1/parties/${party.id}`)
      .send({
        expectedVersion: party.version,
        legalName: `After ${tag()} Pvt. Ltd.`,
        website: 'example.org',
        panVatNo: newPan,
        industry: 'Retail',
        kind: 'proprietor',
        vatRegistered: true,
        addressLine: 'Durbar Marg 1',
        addressCity: 'Kathmandu',
        defaultCurrency: 'USD',
      });
    expect(patch.status, JSON.stringify(patch.body)).toBe(200);
    const updated = PartyDtoSchema.parse(patch.body);
    expect(updated).toMatchObject({
      website: 'https://example.org/',
      panVatNo: newPan,
      industry: 'Retail',
      kind: 'proprietor',
      vatRegistered: true,
      addressLine: 'Durbar Marg 1',
      addressCity: 'Kathmandu',
      defaultCurrency: 'USD',
    });
    expect(updated.version).toBeGreaterThan(party.version);

    const stale = await request(baseUrl)
      .patch(`/v1/parties/${party.id}`)
      .send({ expectedVersion: party.version, industry: 'Mining' });
    expect(stale.status).toBe(409);

    const halfAddress = await request(baseUrl)
      .patch(`/v1/parties/${party.id}`)
      .send({ expectedVersion: updated.version, addressLine: null });
    expect(halfAddress.status).toBe(400);

    const badCountry = await request(baseUrl)
      .patch(`/v1/parties/${party.id}`)
      .send({ expectedVersion: updated.version, country: 'IN' });
    expect(badCountry.status).toBe(400);

    const clear = await request(baseUrl).patch(`/v1/parties/${party.id}`).send({
      expectedVersion: updated.version,
      website: null,
      panVatNo: null,
      addressLine: null,
      addressCity: null,
    });
    expect(clear.status).toBe(200);
    const cleared = PartyDtoSchema.parse(clear.body);
    expect(cleared).toMatchObject({
      website: null,
      panVatNo: null,
      addressLine: null,
      addressCity: null,
    });
    expect(cleared.version).toBeGreaterThan(updated.version);

    // Another party holding a PAN makes a move to that PAN a 409.
    asStaff(a, 'founder');
    const otherPan = panOf();
    const other = await createParty({
      panVatNo: otherPan,
      contact: contactBody({ fullName: 'Other' }),
    });
    asStaff(a, 'sales');
    const conflict = await request(baseUrl)
      .patch(`/v1/parties/${party.id}`)
      .send({ expectedVersion: cleared.version, panVatNo: otherPan });
    expect(conflict.status).toBe(409);
    expect(errorOf(conflict.body).code).toBe('duplicate_pan_vat');

    const again = await request(baseUrl)
      .patch(`/v1/parties/${other.id}`)
      .send({ expectedVersion: other.version, industry: 'Retail' });
    expect(again.status).toBe(200);
  });

  it('requires an admin for identity edits on a multi-role organization', async () => {
    asStaff(a, 'founder');
    const multi = await createParty({ roles: ['customer', 'vendor'] });
    const single = await createParty({ roles: ['customer'] });

    asStaff(a, 'sales');
    const deniedMulti = await request(baseUrl)
      .patch(`/v1/parties/${multi.id}`)
      .send({ expectedVersion: multi.version, industry: 'Retail' });
    expect(deniedMulti.status).toBe(403);
    const allowedSingle = await request(baseUrl)
      .patch(`/v1/parties/${single.id}`)
      .send({ expectedVersion: single.version, industry: 'Retail' });
    expect(allowedSingle.status).toBe(200);

    asStaff(a, 'founder');
    const allowedMulti = await request(baseUrl)
      .patch(`/v1/parties/${multi.id}`)
      .send({ expectedVersion: multi.version, industry: 'Wholesale' });
    expect(allowedMulti.status).toBe(200);

    asGrants(a, [['admin.roles.write', 'all']]);
    const allowedByAdmin = await request(baseUrl)
      .patch(`/v1/parties/${multi.id}`)
      .send({
        expectedVersion: PartyDtoSchema.parse(allowedMulti.body).version,
        industry: 'Services',
      });
    expect(allowedByAdmin.status).toBe(200);
  });
});

describe('roles attach (R-3)', () => {
  it('attaches roles with the role-owner permission, is idempotent and creates the profile row', async () => {
    asStaff(a, 'founder');
    const party = await createParty({ roles: ['customer'] });

    asStaff(a, 'sales');
    const attachPartner = await request(baseUrl)
      .post(`/v1/parties/${party.id}/roles`)
      .send({ role: 'partner' });
    expect(attachPartner.status).toBe(200);
    expect(PartyDtoSchema.parse(attachPartner.body).roles).toEqual(['customer', 'partner']);
    const deniedVendor = await request(baseUrl)
      .post(`/v1/parties/${party.id}/roles`)
      .send({ role: 'vendor' });
    expect(deniedVendor.status).toBe(403);

    asStaff(a, 'procurement');
    const attachVendor = await request(baseUrl)
      .post(`/v1/parties/${party.id}/roles`)
      .send({ role: 'vendor' });
    expect(attachVendor.status).toBe(200);
    expect(PartyDtoSchema.parse(attachVendor.body).roles).toEqual([
      'customer',
      'vendor',
      'partner',
    ]);
    const vendorProfile = await db.select().from(vendors).where(eq(vendors.id, party.id));
    expect(vendorProfile).toHaveLength(1);
    const customerProfile = await db.select().from(customers).where(eq(customers.id, party.id));
    expect(customerProfile).toHaveLength(1);

    const again = await request(baseUrl)
      .post(`/v1/parties/${party.id}/roles`)
      .send({ role: 'vendor' });
    expect(again.status).toBe(200);
    expect(PartyDtoSchema.parse(again.body).roles).toEqual(['customer', 'vendor', 'partner']);
    expect(await db.select().from(vendors).where(eq(vendors.id, party.id))).toHaveLength(1);

    asStaff(a, 'founder');
    const partnerOnly = await createParty({ roles: ['partner'] });
    asStaff(a, 'sales');
    const attachCustomer = await request(baseUrl)
      .post(`/v1/parties/${partnerOnly.id}/roles`)
      .send({ role: 'customer' });
    expect(attachCustomer.status).toBe(200);
    expect(PartyDtoSchema.parse(attachCustomer.body).roles).toEqual(['customer', 'partner']);
    expect(await db.select().from(customers).where(eq(customers.id, partnerOnly.id))).toHaveLength(
      1,
    );
  });
});

describe('contacts CRUD, flags, last-contact rule and billing recipients', () => {
  it('creates, updates, promotes and removes contacts with emails and phones', async () => {
    asStaff(a, 'sales');
    const party = await createParty({
      contact: contactBody({ fullName: 'Initial Contact' }),
    });
    const initialContactId = party.contacts![0]!.id;

    const billingEmail = `billing-${tag()}@example.com`;
    const workEmail = `work-${tag()}@example.com`;
    const createRes = await request(baseUrl)
      .post(`/v1/parties/${party.id}/contacts`)
      .send({
        fullName: 'Ravi Kumar',
        title: 'Accounts Manager',
        emails: [
          { email: billingEmail.toUpperCase(), isPrimary: true, label: 'billing' },
          { email: workEmail, isPrimary: false, label: 'work' },
        ],
        phones: [npMobile],
        receivesBilling: true,
        receivesProcurement: true,
        portalContact: true,
      });
    expect(createRes.status, JSON.stringify(createRes.body)).toBe(201);
    const ravi = PartyContactDtoSchema.parse(createRes.body);
    expect(ravi).toMatchObject({
      partyId: party.id,
      fullName: 'Ravi Kumar',
      title: 'Accounts Manager',
      email: billingEmail,
      isPrimary: false,
      receivesBilling: true,
      receivesProcurement: true,
      portalContact: true,
      version: 1,
    });
    expect(ravi.emails).toEqual([
      { email: billingEmail, label: 'billing', isPrimary: true },
      { email: workEmail, label: 'work', isPrimary: false },
    ]);
    expect(ravi.phones).toEqual([npMobile]);

    const [stored] = await db.select().from(partyContacts).where(eq(partyContacts.id, ravi.id));
    expect(stored?.emailNorm).toBe(billingEmail);
    expect(
      await db.select().from(partyContactEmails).where(eq(partyContactEmails.contactId, ravi.id)),
    ).toHaveLength(2);

    const secondPrimary = await request(baseUrl)
      .post(`/v1/parties/${party.id}/contacts`)
      .send({ fullName: 'Another Primary', isPrimary: true });
    expect(secondPrimary.status).toBe(409);
    expect(errorOf(secondPrimary.body).code).toBe('primary_contact_exists');

    const updateRes = await request(baseUrl)
      .patch(`/v1/parties/${party.id}/contacts/${ravi.id}`)
      .send({
        expectedVersion: ravi.version,
        fullName: 'Ravi K. Kumar',
        isPrimary: true,
        emails: [{ email: workEmail, isPrimary: true, label: 'work' }],
        phones: [{ ...usWork, e164: '+14155552672' }],
      });
    expect(updateRes.status, JSON.stringify(updateRes.body)).toBe(200);
    const updated = PartyContactDtoSchema.parse(updateRes.body);
    expect(updated).toMatchObject({
      fullName: 'Ravi K. Kumar',
      isPrimary: true,
      email: workEmail,
      version: 2,
    });
    expect(updated.emails).toEqual([{ email: workEmail, label: 'work', isPrimary: true }]);
    expect(updated.phones).toEqual([{ ...usWork, e164: '+14155552672' }]);
    const [demoted] = await db
      .select()
      .from(partyContacts)
      .where(eq(partyContacts.id, initialContactId));
    expect(demoted?.isPrimary).toBe(false);

    const stale = await request(baseUrl)
      .patch(`/v1/parties/${party.id}/contacts/${ravi.id}`)
      .send({ expectedVersion: ravi.version, title: 'Stale' });
    expect(stale.status).toBe(409);

    const clearEmail = await request(baseUrl)
      .patch(`/v1/parties/${party.id}/contacts/${ravi.id}`)
      .send({ expectedVersion: updated.version, emails: [] });
    expect(clearEmail.status).toBe(200);
    const cleared = PartyContactDtoSchema.parse(clearEmail.body);
    expect(cleared.email).toBeNull();
    expect(cleared.emails).toEqual([]);
    expect(
      await db.select().from(partyContactEmails).where(eq(partyContactEmails.contactId, ravi.id)),
    ).toHaveLength(0);

    const listRes = await request(baseUrl).get(`/v1/parties/${party.id}/contacts`);
    expect(listRes.status).toBe(200);
    expect((listRes.body as { id: string }[]).map((c) => c.id)).toEqual([
      ravi.id,
      initialContactId,
    ]);

    // Removing the primary promotes the next live contact.
    const removeRes = await request(baseUrl)
      .delete(`/v1/parties/${party.id}/contacts/${ravi.id}`)
      .send({ expectedVersion: cleared.version });
    expect(removeRes.status).toBe(204);
    const [removed] = await db.select().from(partyContacts).where(eq(partyContacts.id, ravi.id));
    expect(removed).toMatchObject({
      isPrimary: false,
      receivesBilling: false,
      receivesProcurement: false,
      portalContact: false,
      removedBy: current.userId,
    });
    expect(removed?.removedAt).not.toBeNull();
    const [promoted] = await db
      .select()
      .from(partyContacts)
      .where(eq(partyContacts.id, initialContactId));
    expect(promoted?.isPrimary).toBe(true);

    const patchRemoved = await request(baseUrl)
      .patch(`/v1/parties/${party.id}/contacts/${ravi.id}`)
      .send({ expectedVersion: cleared.version + 1, title: 'Gone' });
    expect(patchRemoved.status).toBe(409);
    expect(errorOf(patchRemoved.body).code).toBe('contact_removed');

    const removeAgain = await request(baseUrl)
      .delete(`/v1/parties/${party.id}/contacts/${ravi.id}`)
      .send({ expectedVersion: cleared.version + 1 });
    expect(removeAgain.status).toBe(409);

    const lastDelete = await request(baseUrl)
      .delete(`/v1/parties/${party.id}/contacts/${initialContactId}`)
      .send({ expectedVersion: promoted!.version });
    expect(lastDelete.status).toBe(409);
    expect(errorOf(lastDelete.body).message).toMatch(/at least one contact/);

    const listAfter = await request(baseUrl).get(`/v1/parties/${party.id}/contacts`);
    expect((listAfter.body as { id: string }[]).map((c) => c.id)).toEqual([initialContactId]);
  });

  it('enforces write permissions for contacts and resolves billing recipients per I-1', async () => {
    asStaff(a, 'procurement');
    const party = await createParty({ roles: ['vendor'] });
    asStaff(a, 'sales');
    const denied = await request(baseUrl)
      .post(`/v1/parties/${party.id}/contacts`)
      .send({ fullName: 'Not Allowed' });
    expect(denied.status).toBe(403);

    asGrants(a, [['admin.roles.write', 'all']]);
    const byAdmin = await request(baseUrl)
      .post(`/v1/parties/${party.id}/contacts`)
      .send({ fullName: 'Admin Added' });
    expect(byAdmin.status).toBe(201);

    asStaff(a, 'founder');
    const billingParty = await createParty({ contact: contactBody({ fullName: 'Billing One' }) });
    const firstId = billingParty.contacts![0]!.id;
    const billingLabelled = `billing-label-${tag()}@example.com`;
    const primaryWork = `primary-${tag()}@example.com`;
    const firstPatch = await request(baseUrl)
      .patch(`/v1/parties/${billingParty.id}/contacts/${firstId}`)
      .send({
        expectedVersion: 1,
        receivesBilling: true,
        emails: [
          { email: primaryWork, isPrimary: true, label: 'work' },
          { email: billingLabelled, isPrimary: false, label: 'billing' },
        ],
      });
    expect(firstPatch.status).toBe(200);

    const secondEmail = `second-${tag()}@example.com`;
    const secondRes = await request(baseUrl)
      .post(`/v1/parties/${billingParty.id}/contacts`)
      .send({ fullName: 'Billing Two', receivesBilling: true, email: secondEmail });
    expect(secondRes.status).toBe(201);
    const noEmail = await request(baseUrl)
      .post(`/v1/parties/${billingParty.id}/contacts`)
      .send({ fullName: 'Billing No Email', receivesBilling: true });
    expect(noEmail.status).toBe(201);
    const notBilling = await request(baseUrl)
      .post(`/v1/parties/${billingParty.id}/contacts`)
      .send({ fullName: 'Not Billing', email: `ignore-${tag()}@example.com` });
    expect(notBilling.status).toBe(201);

    const recipients = await withTx(db, a, systemActor('test'), (tx) =>
      contactsService.resolveBillingRecipients(
        tx,
        { tenantId: a.tenantId, organizationId: entityA2 },
        billingParty.id,
      ),
    );
    expect(recipients).toEqual(
      expect.arrayContaining([
        { contactId: firstId, fullName: 'Billing One', email: billingLabelled },
        {
          contactId: PartyContactDtoSchema.parse(secondRes.body).id,
          fullName: 'Billing Two',
          email: secondEmail,
        },
      ]),
    );
    expect(recipients).toHaveLength(2);
  });
});

describe('readiness matrix and action guard (Q-5)', () => {
  it('reports every action from one snapshot, then turns ready once fields are filled', async () => {
    asStaff(a, 'sales');
    const party = await createParty({ contact: contactBody({ fullName: 'Minimal Contact' }) });

    const allRes = await request(baseUrl).get(`/v1/parties/${party.id}/readiness`);
    expect(allRes.status, JSON.stringify(allRes.body)).toBe(200);
    const all = (allRes.body as unknown[]).map((item) => PartyReadinessDtoSchema.parse(item));
    expect(all.map((item) => item.action)).toEqual([...PARTY_ACTIONS]);
    const byAction = Object.fromEntries(all.map((item) => [item.action, item]));
    expect(byAction['create']?.ready).toBe(true);
    expect(byAction['send_quotation']?.issues.map((i) => i.field)).toEqual(['contact_email']);
    expect(byAction['issue_tax_invoice']?.issues.map((i) => i.field)).toEqual([
      'address',
      'pan_vat_no',
    ]);
    expect(byAction['email_invoice']?.issues.map((i) => i.field)).toEqual([
      'billing_contact_email',
    ]);
    expect(byAction['invite_to_portal']?.issues.map((i) => i.field)).toEqual(['contact_email']);
    expect(byAction['submit_verification']?.issues.map((i) => i.field)).toEqual([
      'address',
      'pan_vat_no',
      'contact_phone',
      'contact_email',
    ]);
    expect(byAction['approve_verification']?.issues.map((i) => i.field)).toEqual([
      'address',
      'pan_vat_no',
      'contact_phone',
      'contact_email',
    ]);
    expect(byAction['raise_po']?.issues.map((i) => i.field)).toEqual(['vendor_approved']);
    expect(byAction['record_bill']?.issues.map((i) => i.field)).toEqual(['vendor_approved']);
    expect(byAction['pay_out']?.issues.map((i) => i.field)).toEqual([
      'vendor_approved',
      'active_bank_account',
    ]);

    const one = await request(baseUrl)
      .get(`/v1/parties/${party.id}/readiness`)
      .query({ action: 'issue_tax_invoice' });
    expect(one.status).toBe(200);
    expect(PartyReadinessDtoSchema.parse(one.body)).toMatchObject({
      partyId: party.id,
      action: 'issue_tax_invoice',
      ready: false,
    });
    expect(
      (await request(baseUrl).get(`/v1/parties/${party.id}/readiness`).query({ action: 'bogus' }))
        .status,
    ).toBe(400);
    expect((await request(baseUrl).get(`/v1/parties/${randomUUID()}/readiness`)).status).toBe(404);

    const pan = panOf();
    const patchedParty = await request(baseUrl).patch(`/v1/parties/${party.id}`).send({
      expectedVersion: party.version,
      addressLine: 'Durbar Marg 1',
      addressCity: 'Kathmandu',
      panVatNo: pan,
    });
    expect(patchedParty.status).toBe(200);
    const contactId = party.contacts![0]!.id;
    const patchedContact = await request(baseUrl)
      .patch(`/v1/parties/${party.id}/contacts/${contactId}`)
      .send({
        expectedVersion: 1,
        email: `billing-ready-${tag()}@example.com`,
        phones: [npMobile],
        receivesBilling: true,
        portalContact: true,
      });
    expect(patchedContact.status).toBe(200);

    const readyRes = await request(baseUrl).get(`/v1/parties/${party.id}/readiness`);
    const readyAll = (readyRes.body as unknown[])
      .map((item) => PartyReadinessDtoSchema.parse(item))
      .filter((item) =>
        [
          'issue_tax_invoice',
          'email_invoice',
          'invite_to_portal',
          'send_quotation',
          'submit_verification',
          'approve_verification',
        ].includes(item.action),
      );
    for (const item of readyAll) {
      expect(item.ready, `${item.action}: ${JSON.stringify(item.issues)}`).toBe(true);
    }

    const assertBlocked = await withTx(db, a, systemActor('test'), async (tx) => {
      try {
        await readinessService.assertActionReady(
          tx,
          { tenantId: a.tenantId, organizationId: entityA2 },
          party.id,
          'raise_po',
        );
        return null;
      } catch (error) {
        return error;
      }
    });
    expect(assertBlocked).toBeInstanceOf(ConflictException);
    expect((assertBlocked as ConflictException).getResponse()).toMatchObject({
      code: 'party_not_ready',
      details: { action: 'raise_po' },
    });

    const assertReady = await withTx(db, a, systemActor('test'), (tx) =>
      readinessService.assertActionReady(
        tx,
        { tenantId: a.tenantId, organizationId: entityA2 },
        party.id,
        'issue_tax_invoice',
      ),
    );
    expect(assertReady.ready).toBe(true);

    const pre = readinessService.preCreateReadiness({ legalName: 'Acme' });
    expect(pre).toMatchObject({ partyId: null, action: 'create', ready: false });
    expect(pre.issues.map((issue) => issue.field)).toEqual(['contact_name']);
    expect(
      readinessService.preCreateReadiness({
        legalName: 'Acme',
        contactFullName: 'Sita',
      }).ready,
    ).toBe(true);
  });

  it('gates raise_po/record_bill/pay_out on an approved vendor', async () => {
    asStaff(a, 'procurement');
    const vendorParty = await createParty({ roles: ['vendor'] });
    const before = await request(baseUrl)
      .get(`/v1/parties/${vendorParty.id}/readiness`)
      .query({ action: 'raise_po' });
    expect(PartyReadinessDtoSchema.parse(before.body).ready).toBe(false);

    await withTx(db, a, systemActor('test'), (tx) =>
      tx
        .update(vendors)
        .set({ status: 'approved', approvedBy: approverA, updatedAt: now })
        .where(eq(vendors.id, vendorParty.id)),
    );
    const after = await request(baseUrl)
      .get(`/v1/parties/${vendorParty.id}/readiness`)
      .query({ action: 'record_bill' });
    expect(PartyReadinessDtoSchema.parse(after.body).ready).toBe(true);
    const payOut = await request(baseUrl)
      .get(`/v1/parties/${vendorParty.id}/readiness`)
      .query({ action: 'pay_out' });
    const payOutDto = PartyReadinessDtoSchema.parse(payOut.body);
    expect(payOutDto.ready).toBe(false);
    expect(payOutDto.issues.map((issue) => issue.field)).toEqual(['active_bank_account']);
  });
});

describe('legacy code lookup, exact normalized name and Q-7 near matches', () => {
  it('finds a party by neutral code or alias and by exact normalized name', async () => {
    asStaff(a, 'founder');
    const group = tag();
    const pan = panOf();
    const alpha = await createParty({
      legalName: `Alpha ${group} Traders Pvt. Ltd.`,
      panVatNo: pan,
      contact: contactBody({
        fullName: 'Alpha Contact',
        email: `a-${group}@alpha-${group}.example`,
      }),
    });
    const aliasCode = `CUS-LEGACY-${group}`;
    await addAlias(alpha.id, aliasCode);

    const byCode = await partiesService.findByCodeOrAlias(db, a.tenantId, alpha.code);
    expect(byCode?.id).toBe(alpha.id);
    const byAlias = await partiesService.findByCodeOrAlias(
      db,
      a.tenantId,
      aliasCode.toLowerCase(),
      'customer',
    );
    expect(byAlias?.id).toBe(alpha.id);
    expect(await partiesService.findByCodeOrAlias(db, a.tenantId, aliasCode, 'vendor')).toBeNull();
    expect(await partiesService.findByCodeOrAlias(db, a.tenantId, 'NOPE')).toBeNull();

    const exact = await partiesService.findExactNormalizedName(
      db,
      a.tenantId,
      `ALPHA ${group} TRADERS PRIVATE LIMITED`,
    );
    expect(exact).toMatchObject({
      partyId: alpha.id,
      code: alpha.code,
      legalName: alpha.legalName,
      panVatNo: pan,
      roles: ['customer'],
    });
    expect(
      await partiesService.findExactNormalizedName(db, a.tenantId, `Nothing ${group} Ltd`),
    ).toBeNull();
  });

  it('lists near matches by PAN, email domain and similar name with one best reason per party', async () => {
    asStaff(a, 'founder');
    const group = tag();
    const panA = panOf();
    const alpha = await createParty({
      legalName: `Alpha ${group} Traders Pvt. Ltd.`,
      panVatNo: panA,
      contact: contactBody({
        fullName: 'Alpha Contact',
        email: `a-${group}@alpha-${group}.example`,
      }),
    });
    const beta = await createParty({
      legalName: `Beta ${group} Supplies Pvt. Ltd.`,
      contact: contactBody({
        fullName: 'Beta Contact',
        email: `b-${group}@beta-${group}.example`,
      }),
    });
    const himalayan = await createParty({
      legalName: `Himalayan ${group} Traders Pvt. Ltd.`,
    });

    const byPan = await partiesService.findNearMatches(db, a.tenantId, {
      panVatNo: panA.toLowerCase(),
    });
    expect(byPan).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          partyId: alpha.id,
          reason: 'same_pan',
          roles: ['customer'],
        }),
      ]),
    );

    const byDomain = await partiesService.findNearMatches(db, a.tenantId, {
      emails: [`other@alpha-${group}.example`],
    });
    expect(byDomain.map((match: PartyNearMatch) => match.partyId)).toContain(alpha.id);
    expect(byDomain.find((match) => match.partyId === alpha.id)?.reason).toBe('same_email_domain');

    const byName = await partiesService.findNearMatches(db, a.tenantId, {
      legalName: `Himalyan ${group} Traders`,
    });
    const nameMatch = byName.find((match) => match.partyId === himalayan.id);
    expect(nameMatch, JSON.stringify(byName)).toMatchObject({ reason: 'similar_name' });

    const excluded = await partiesService.findNearMatches(db, a.tenantId, {
      panVatNo: panA,
      excludePartyId: alpha.id,
    });
    expect(excluded.map((match) => match.partyId)).not.toContain(alpha.id);

    const withEmailDomain = await partiesService.findNearMatches(db, a.tenantId, {
      emails: [`c@beta-${group}.example`],
    });
    expect(withEmailDomain.map((match) => match.partyId)).toContain(beta.id);
  });
});
