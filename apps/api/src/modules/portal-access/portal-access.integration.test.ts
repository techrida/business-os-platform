// Integration tests of portal access on a real Postgres (Testcontainers, needs Docker in WSL).
// Real: every migration as bos_owner, queries as bos_app, the controller behind the production body parser and
// error filter, PortalAccessService, SqlPortalAccessStore, SqlUsersStore, the idempotency helper, AuditService,
// and then the tenancy path a token takes (IdpOrgResolver + UserMirror.resolve). Faked: ZITADEL (an in-memory
// client), the request context, and the users queue. Route-level @Can is the tenancy interceptor's job; the
// route-policy sweep (route-policy.check.test.ts) covers it now that AppModule imports PortalAccessModule.
// Run: pnpm --filter @bos/api exec vitest run src/modules/portal-access/portal-access.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_ROLE_PERMISSIONS,
  PortalCompanyUserSchema,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { AuditService } from '../../platform/audit/audit.service';
import { CAN_KEY } from '../../platform/authz/decorators';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { IdpOrgResolver } from '../../platform/tenancy/idp-org-resolver';
import { UserMirror } from '../../platform/users/user-mirror';
import type { UsersSyncData } from '../../platform/users/users.constants';
import { FakeSignOutMarks } from '../../platform/users/users.fakes';
import { SqlUsersStore } from '../../platform/users/users.store';
import type { ZitadelAdminClient } from '../../platform/users/zitadel-admin.client';
import { FakePortalZitadel } from './test/portal-company-users.fake';
import { PortalCompanyUsersController } from './portal-company-users.controller';
import { PortalCompanyUsersService } from './portal-company-users.service';
import { PortalCompanyUsersStore } from './portal-company-users.store';
import { PartyReadinessService } from '../parties/party-readiness.service';
import { PortalAccessController } from './portal-access.controller';
import { PortalAccessService } from './portal-access.service';
import { SqlPortalAccessStore } from './portal-access.store';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const ADDRESS = { line: 'Durbar Marg 1', city: 'Kathmandu' };

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
let scope: { tenantId: string; organizationId: string };
let scope2: { tenantId: string; organizationId: string };
let staffIdpOrgId: string;
let founder: string;
let sales: string;
const zitadel = new FakePortalZitadel();
let portalPrincipal: Principal | null = null;
const queue = { add: vi.fn().mockResolvedValue({}) } as unknown as Queue<UsersSyncData>;

const principalNow = (): Principal => ({
  userId: founder,
  zitadelUserId: `z-${founder}`,
  ...scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: staffIdpOrgId,
  roles: ['founder'],
  departmentId: null,
  status: 'active',
  grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.founder)) as Map<Permission, Scope>,
});
const caller = {
  current: () => ({
    scope,
    actor: {
      kind: 'user' as const,
      id: portalPrincipal?.userId ?? founder,
      correlationId: 'test-corr',
    },
    principal: portalPrincipal ?? principalNow(),
  }),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin0 = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin0.end();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 6 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  staffIdpOrgId = tenant.idpOrgId;
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const tenant2 = await createTenantWithEntity(appPool);
  scope2 = { tenantId: tenant2.tenantId, organizationId: tenant2.organizationId };
  founder = (await createStaffUser(appPool, { ...scope, idpOrgId: staffIdpOrgId })).userId;
  sales = (await createStaffUser(appPool, { ...scope, idpOrgId: staffIdpOrgId })).userId;

  const audit = new AuditService(db);
  const store = new SqlPortalAccessStore(db, new SqlUsersStore(db), audit);
  const readiness = new PartyReadinessService(db, {} as never, {} as never);
  const service = new PortalAccessService(
    store,
    zitadel as unknown as ZitadelAdminClient,
    caller,
    db,
    readiness,
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [PortalAccessController, PortalCompanyUsersController],
    providers: [
      { provide: PortalAccessService, useValue: service },
      {
        provide: PortalCompanyUsersService,
        useValue: new PortalCompanyUsersService(
          new PortalCompanyUsersStore(db, new SqlUsersStore(db), audit),
          zitadel.asClient(),
          caller,
          new FakeSignOutMarks(),
        ),
      },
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

// ---------------------------------------------------------------------------------------------- helpers

/**
 * A customer in `s`'s tenant with one contact, and its KYB case in `kyb` (none when null). No portal org yet:
 * the party is inserted here rather than with the `createParty` fixture, because that fixture also links an
 * idp_orgs row, which would make every grant take the reused-org path (no org created, linked or audited).
 */
async function newCustomer(
  kyb: 'approved' | 'submitted' | null,
  s = scope,
  email: string | null = `ana-${randomUUID().slice(0, 8)}@acme.test`,
  // F1-Q31: the account owner invites the first portal admin. The caller (founder) owns it unless a test says not.
  owner: string | null = s === scope ? founder : null,
): Promise<{ customerId: string; contactId: string }> {
  const partyId = randomUUID();
  const contactId = randomUUID();
  await withTx(db, s, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.parties (id, tenant_id, kind, code, legal_name, address_line, address_city, country)
          VALUES (${partyId}, ${s.tenantId}, 'company', ${`PTY-${partyId.slice(0, 8)}`}, 'Acme Pvt. Ltd.',
                  ${ADDRESS.line}, ${ADDRESS.city}, 'NP')`,
    );
    await tx.execute(
      sql`INSERT INTO app.party_roles (tenant_id, party_id, role)
          VALUES (${s.tenantId}, ${partyId}, 'customer')`,
    );
    await tx.execute(
      sql`INSERT INTO app.customers (id, tenant_id, owner_user_id)
          VALUES (${partyId}, ${s.tenantId}, ${owner})`,
    );
    await tx.execute(
      sql`INSERT INTO app.party_contacts (id, tenant_id, party_id, full_name, email_norm, country)
          VALUES (${contactId}, ${s.tenantId}, ${partyId}, 'Ana Bista', ${email}, 'NP')`,
    );
    if (email !== null) {
      await tx.execute(
        sql`INSERT INTO app.party_contact_emails (tenant_id, contact_id, email_norm, is_primary)
            VALUES (${s.tenantId}, ${contactId}, ${email}, true)`,
      );
    }
    if (kyb !== null) {
      const decided = kyb === 'approved';
      await tx.execute(
        sql`INSERT INTO app.verification_cases
              (tenant_id, party_id, status, submitted_by_user_id, submitted_at, reviewer_user_id, decided_at)
            VALUES (${s.tenantId}, ${partyId}, ${kyb}, ${s === scope ? sales : null}, now(),
                    ${decided && s === scope ? founder : null}, ${decided ? sql`now()` : null})`,
      );
    }
  });
  return { customerId: partyId, contactId };
}

const grant = (customerId: string, contactId: string, key = randomUUID()) =>
  request(baseUrl)
    .post(`/v1/customers/${customerId}/portal-access`)
    .set('Idempotency-Key', key)
    .send({ contactId });

async function rows<T>(query: string, values: unknown[]): Promise<T[]> {
  return (await appPool.query(query, values)).rows as T[];
}

// ------------------------------------------------------------------------------------------------ tests

describe('POST /v1/customers/:id/portal-access', () => {
  it('writes the idp_orgs row and an invited customer_admin, and the new user resolves as a customer principal', async () => {
    const { customerId, contactId } = await newCustomer('approved');
    const res = await grant(customerId, contactId);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const body = res.body as { userId: string; idpOrgId: string; inviteSent: boolean };
    expect(body.inviteSent).toBe(true);

    const [org] = await rows<{
      id: string;
      kind: string;
      party_id: string;
      zitadel_org_id: string;
    }>(
      'SELECT id, kind, party_id, zitadel_org_id FROM app.idp_orgs WHERE tenant_id = $1 AND party_id = $2',
      [scope.tenantId, customerId],
    );
    expect(org).toMatchObject({ id: body.idpOrgId, kind: 'customer', party_id: customerId });
    const [user] = await rows<{
      id: string;
      idp_org_id: string;
      status: string;
      zitadel_user_id: string;
    }>('SELECT id, idp_org_id, status, zitadel_user_id FROM app.users WHERE id = $1', [
      body.userId,
    ]);
    expect(user).toMatchObject({ idp_org_id: body.idpOrgId, status: 'invited' });
    const roles = await rows<{ role_key: string }>(
      'SELECT role_key FROM app.user_roles WHERE tenant_id = $1 AND user_id = $2',
      [scope.tenantId, body.userId],
    );
    expect(roles.map((r) => r.role_key)).toEqual(['customer_admin']);
    expect(zitadel.projectGrants.at(-1)).toEqual({
      orgId: org!.zitadel_org_id,
      roles: ['customer_user', 'customer_admin'],
    });
    const audit = await ownerPool.query<{ action: string }>(
      `SELECT action FROM audit.audit_events
        WHERE entity_type = 'customer' AND entity_id = $1 AND action LIKE 'portal_access.%' ORDER BY id`,
      [customerId],
    );
    expect(audit.rows.map((a) => a.action)).toEqual([
      'portal_access.requested',
      'portal_access.org_linked',
      'portal_access.zitadel_org_created',
      'portal_access.login_policy_pinned',
      'portal_access.project_granted',
      'portal_access.zitadel_user_created',
      'portal_access.role_granted',
      'portal_access.invite_sent',
      'portal_access.granted',
    ]);

    // What the tenancy interceptor does with a token from the new org: the org resolves to the customer
    // party, and the user row is found (and turns active, as an accepted invite does).
    const resolved = await new IdpOrgResolver(db, () => Date.now()).resolve(org!.zitadel_org_id);
    expect(resolved).toMatchObject({
      kind: 'customer',
      partyId: customerId,
      tenantId: scope.tenantId,
    });
    const mirror = new UserMirror(
      db,
      new SqlUsersStore(db),
      zitadel as unknown as ZitadelAdminClient,
      queue,
      new FakeSignOutMarks(),
    );
    const me = await mirror.resolve({
      zitadelUserId: user!.zitadel_user_id,
      tenantId: resolved.tenantId,
      idpOrgId: resolved.idpOrgId,
    });
    expect(me).toMatchObject({
      userId: body.userId,
      idpOrgId: body.idpOrgId,
      status: 'active',
      memberships: [],
    });
  });

  it('replays the same key and reuses the org and user on a new key', async () => {
    const { customerId, contactId } = await newCustomer('approved');
    const key = randomUUID();
    const first = await grant(customerId, contactId, key);
    expect(first.status).toBe(201);
    zitadel.calls = [];
    const replay = await grant(customerId, contactId, key);
    expect(replay.body).toEqual(first.body);
    expect(zitadel.calls).toEqual([]);
    const other = await newCustomer('approved');
    expect((await grant(other.customerId, other.contactId, key)).status).toBe(422);
    expect(zitadel.calls).toEqual([]);
    zitadel.calls = [];
    const again = await grant(customerId, contactId);
    expect(again.status).toBe(201);
    expect((again.body as { userId: string }).userId).toBe(
      (first.body as { userId: string }).userId,
    );
    expect(zitadel.calls).not.toContain('createOrganization');
    expect(zitadel.calls).not.toContain('createHuman');
    expect(zitadel.calls).not.toContain('sendInviteCode');
    const orgs = await rows('SELECT 1 FROM app.idp_orgs WHERE party_id = $1', [customerId]);
    expect(orgs).toHaveLength(1);
  });

  it('re-grants an existing customer_user as customer_admin in the provider and SQL mirror', async () => {
    const { customerId, contactId } = await newCustomer('approved');
    const key = randomUUID();
    const first = await grant(customerId, contactId, key);
    expect(first.status).toBe(201);
    const { userId } = first.body as { userId: string };
    const [user] = await rows<{ zitadel_user_id: string }>(
      'SELECT zitadel_user_id FROM app.users WHERE id = $1',
      [userId],
    );
    const zId = user!.zitadel_user_id;
    // Represent a portal user from before K8 assigned the admin role.
    zitadel.grants.set(zId, ['customer_user']);
    await withTx(db, scope, systemActor('test'), (tx) =>
      new SqlUsersStore(db).replaceRoles(tx, scope, userId, ['customer_user']),
    );
    zitadel.calls = [];
    expect((await grant(customerId, contactId, key)).body).toEqual(first.body);
    expect(zitadel.calls).toEqual([]);
    expect(zitadel.grants.get(zId)).toEqual(['customer_user']);
    const again = await grant(customerId, contactId);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ userId, inviteSent: false });
    expect(zitadel.grants.get(zId)).toEqual(['customer_admin']);
    expect(await rows('SELECT role_key FROM app.user_roles WHERE user_id = $1', [userId])).toEqual([
      { role_key: 'customer_admin' },
    ]);
  });

  it('answers 409 kyb_not_verified for a submitted case and for no case, writing nothing', async () => {
    for (const kyb of ['submitted', null] as const) {
      const { customerId, contactId } = await newCustomer(kyb);
      const res = await grant(customerId, contactId);
      expect(res.status).toBe(409);
      // ErrorBodyFilter keeps the code only because kyb_not_verified is in its CONFLICT_CODES.
      expect((res.body as { error: { code: string } }).error.code).toBe('kyb_not_verified');
      expect(
        await rows('SELECT 1 FROM app.idp_orgs WHERE party_id = $1', [customerId]),
      ).toHaveLength(0);
    }
  });

  it('answers 404 for a removed contact and grants nothing (C31)', async () => {
    const { customerId, contactId } = await newCustomer('approved');
    // A removed contact keeps its row (C31) but cannot become a portal admin.
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.party_contacts SET removed_at = now(), removed_by = ${founder}
            WHERE id = ${contactId}`,
      ),
    );
    const res = await grant(customerId, contactId);
    expect(res.status).toBe(404);
    expect(await rows('SELECT 1 FROM app.idp_orgs WHERE party_id = $1', [customerId])).toHaveLength(
      0,
    );
  });

  it('answers 400 for a contact without an email', async () => {
    const { customerId, contactId } = await newCustomer('approved', scope, null);
    const res = await grant(customerId, contactId);
    // The error filter turns any 400 into code bad_request (contact_email_missing is not a known reason).
    expect(res.status).toBe(400);
  });

  describe('first portal admin (F1-Q31)', () => {
    const codeOf = (res: request.Response) => (res.body as { error: { code: string } }).error.code;

    it('refuses 409 first_admin_owner_only when the caller is not the account owner, writing nothing', async () => {
      const { customerId, contactId } = await newCustomer('approved', scope, undefined, sales);
      const before = zitadel.calls.length;
      const res = await grant(customerId, contactId);
      expect(res.status).toBe(409);
      expect(codeOf(res)).toBe('first_admin_owner_only');
      expect(zitadel.calls.length).toBe(before);
      expect(
        await rows('SELECT 1 FROM app.idp_orgs WHERE party_id = $1', [customerId]),
      ).toHaveLength(0);
    });

    it('refuses 409 account_owner_missing when the customer has no account owner', async () => {
      const { customerId, contactId } = await newCustomer('approved', scope, undefined, null);
      const res = await grant(customerId, contactId);
      expect(res.status).toBe(409);
      expect(codeOf(res)).toBe('account_owner_missing');
    });

    it('answers 404 for a contact of another customer in the same tenant, before ZITADEL', async () => {
      const { customerId } = await newCustomer('approved');
      const other = await newCustomer('approved');
      const before = zitadel.calls.length;
      const res = await grant(customerId, other.contactId);
      expect(res.status).toBe(404);
      expect((res.body as { error: { message: string } }).error.message).toContain(
        'existing contacts',
      );
      expect(zitadel.calls.length).toBe(before);
    });

    it('lets a non-owner holding customer.write grant again once the first admin exists', async () => {
      const { customerId, contactId } = await newCustomer('approved');
      expect((await grant(customerId, contactId)).status).toBe(201);
      await withTx(db, scope, systemActor('test'), (tx) =>
        tx.execute(sql`UPDATE app.customers SET owner_user_id = ${sales} WHERE id = ${customerId}`),
      );
      const again = await grant(customerId, contactId);
      expect(again.status).toBe(201);
    });
  });

  it('answers 404 for a customer of another tenant', async () => {
    const { customerId, contactId } = await newCustomer(null, scope2);
    expect((await grant(customerId, contactId)).status).toBe(404);
  });
});

describe('customer company user management', () => {
  const endpoint = '/v1/portal/users';
  const inviteBody = {
    givenName: 'Dev',
    familyName: 'Sharma',
    email: 'dev@acme.test',
    role: 'customer_user',
  };
  const invite = (body = inviteBody, key = randomUUID()) =>
    request(baseUrl).post(endpoint).set('Idempotency-Key', key).send(body);
  const update = (id: string, body: object) =>
    request(baseUrl).patch(`${endpoint}/${id}`).send(body);
  const cancelInvite = (id: string) => request(baseUrl).post(`${endpoint}/${id}/cancel-invite`);

  async function adminCompany(): Promise<Principal> {
    portalPrincipal = null;
    const target = await newCustomer('approved');
    const response = await grant(target.customerId, target.contactId);
    expect(response.status).toBe(201);
    const { userId, idpOrgId } = response.body as { userId: string; idpOrgId: string };
    const [row] = await rows<{ zitadel_user_id: string }>(
      'SELECT zitadel_user_id FROM app.users WHERE id = $1',
      [userId],
    );
    const z = zitadel.users.get(row!.zitadel_user_id)!;
    z.status = 'active';
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.users SET status = 'active' WHERE id = ${userId}`),
    );
    return {
      ...principalNow(),
      userId,
      idpOrgId,
      zitadelUserId: z.id,
      partyId: target.customerId,
      orgKind: 'customer',
      roles: ['customer_admin'],
      grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.customer_admin)) as Map<
        Permission,
        Scope
      >,
    };
  }

  it('declares portal.users.manage for each HTTP route', () => {
    for (const handler of ['list', 'invite', 'update', 'cancelInvite'] as const) {
      expect(Reflect.getMetadata(CAN_KEY, PortalCompanyUsersController.prototype[handler])).toBe(
        'portal.users.manage',
      );
    }
  });

  it('denies a customer_user on every company user route', async () => {
    portalPrincipal = await adminCompany();
    portalPrincipal = {
      ...portalPrincipal,
      roles: ['customer_user'],
      grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.customer_user)) as Map<
        Permission,
        Scope
      >,
    };
    expect((await request(baseUrl).get(endpoint)).status).toBe(403);
    expect((await invite()).status).toBe(403);
    expect((await update(portalPrincipal.userId, { status: 'disabled' })).status).toBe(403);
    expect((await cancelInvite(portalPrincipal.userId)).status).toBe(403);
    portalPrincipal = null;
  });

  it('invites and mirrors a colleague in its own company, replays without provider writes, and audits the customer actor', async () => {
    const admin = await adminCompany();
    portalPrincipal = admin;
    const key = randomUUID();
    const response = await invite(inviteBody, key);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toMatchObject({
      email: inviteBody.email,
      displayName: 'Dev Sharma',
      role: 'customer_user',
      status: 'invited',
    });
    const user = response.body as { id: string };
    const [mirror] = await rows<{ zitadel_user_id: string; idp_org_id: string; status: string }>(
      'SELECT zitadel_user_id, idp_org_id, status FROM app.users WHERE id = $1',
      [user.id],
    );
    expect(mirror).toMatchObject({ idp_org_id: admin.idpOrgId, status: 'invited' });
    const orgId = zitadel.users.get(admin.zitadelUserId)!.orgId;
    expect(zitadel.users.get(mirror!.zitadel_user_id)?.orgId).toBe(orgId);
    expect(zitadel.setGrantsCalls.at(-1)).toEqual({
      userId: mirror!.zitadel_user_id,
      orgId,
      roles: ['customer_user'],
    });
    expect(zitadel.invites.at(-1)).toBe(mirror!.zitadel_user_id);
    expect(zitadel.projectGrants.at(-1)).toEqual({
      orgId,
      roles: ['customer_user', 'customer_admin'],
    });
    const count = zitadel.calls.length;
    expect((await invite(inviteBody, key)).body).toEqual(response.body);
    expect(zitadel.calls).toHaveLength(count);
    expect((await invite({ ...inviteBody, email: 'other@acme.test' }, key)).status).toBe(422);
    const events = await ownerPool.query<{ action: string }>(
      'SELECT action FROM audit.audit_events WHERE actor_id = $1 AND entity_id = $2 ORDER BY id',
      [admin.userId, admin.partyId],
    );
    expect(events.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'portal.company_user.invite_requested',
        'portal_access.login_policy_pinned',
        'portal_access.project_granted',
        'portal_access.zitadel_user_created',
        'portal_access.role_granted',
        'portal_access.invite_sent',
      ]),
    );
    expect(
      PortalCompanyUserSchema.array()
        .parse((await request(baseUrl).get(endpoint)).body)
        .map((u) => u.id)
        .sort(),
    ).toEqual([admin.userId, user.id].sort());

    // Accept the invite before testing ZITADEL's active -> inactive transition: the person sets a sign-in method, and
    // the first sign-in opens the row.
    zitadel.users.get(mirror!.zitadel_user_id)!.status = 'active';
    zitadel.enrolled.add(mirror!.zitadel_user_id);
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.users SET status = 'active' WHERE id = ${user.id}`),
    );
    const changed = await update(user.id, { role: 'customer_admin', status: 'disabled' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ role: 'customer_admin', status: 'disabled' });
    expect(zitadel.grants.get(mirror!.zitadel_user_id)).toEqual(['customer_admin']);
    expect(zitadel.statusCalls.at(-1)).toBe(`deactivate:${mirror!.zitadel_user_id}`);
    expect((await rows('SELECT status FROM app.users WHERE id = $1', [user.id]))[0]).toEqual({
      status: 'inactive',
    });
    expect(
      (await rows('SELECT role_key FROM app.user_roles WHERE user_id = $1', [user.id]))[0],
    ).toEqual({ role_key: 'customer_admin' });
    expect((await update(user.id, { status: 'active' })).body).toMatchObject({ status: 'active' });
    expect(zitadel.statusCalls.at(-1)).toBe(`reactivate:${mirror!.zitadel_user_id}`);
    portalPrincipal = null;
  });

  it('mirrors and audits a disable even when the requested role change fails', async () => {
    const admin = await adminCompany();
    portalPrincipal = admin;
    const invited = await invite();
    expect(invited.status).toBe(201);
    const user = PortalCompanyUserSchema.parse(invited.body);
    const [mirror] = await rows<{ zitadel_user_id: string }>(
      'SELECT zitadel_user_id FROM app.users WHERE id = $1',
      [user.id],
    );
    const zId = mirror!.zitadel_user_id;
    zitadel.users.get(zId)!.status = 'active';
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.users SET status = 'active' WHERE id = ${user.id}`),
    );
    const spy = vi.spyOn(zitadel, 'setGrants').mockImplementationOnce(() => {
      expect(zitadel.users.get(zId)?.status).toBe('inactive');
      return Promise.reject(new Error('Role update failed'));
    });
    try {
      expect((await update(user.id, { role: 'customer_admin', status: 'disabled' })).status).toBe(
        500,
      );
      expect(zitadel.grants.get(zId)).toEqual(['customer_user']);
      const list = PortalCompanyUserSchema.array().parse(
        (await request(baseUrl).get(endpoint)).body,
      );
      expect(list.find((u) => u.id === user.id)).toMatchObject({
        role: 'customer_user',
        status: 'disabled',
      });
      const audit = await ownerPool.query<{ action: string }>(
        'SELECT action FROM audit.audit_events WHERE actor_id = $1 AND entity_id = $2 ORDER BY id',
        [admin.userId, admin.partyId],
      );
      expect(audit.rows.map((r) => r.action).slice(-2)).toEqual([
        'portal.company_user.update_requested',
        'portal.company_user.status_changed',
      ]);
    } finally {
      spy.mockRestore();
      portalPrincipal = null;
    }
  });

  it('waits for a briefly held identity lease before inviting', async () => {
    portalPrincipal = await adminCompany();
    const usersStore = new SqlUsersStore(db);
    const leaseId = randomUUID();
    expect(await usersStore.claimFounderLease(scope.tenantId, leaseId, 300, 1000)).toBe(true);
    const release = new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        void usersStore.releaseFounderLease(scope.tenantId, leaseId).then(resolve, reject);
      }, 200);
    });
    try {
      const res = await invite();
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    } finally {
      await release;
      portalPrincipal = null;
    }
  });

  it('serializes competing admin removals across the provider call and mirror', async () => {
    const a = await adminCompany();
    portalPrincipal = a;
    const invited = await invite({ ...inviteBody, role: 'customer_admin' });
    expect(invited.status).toBe(201);
    const user = PortalCompanyUserSchema.parse(invited.body);
    const [row] = await rows<{ zitadel_user_id: string }>(
      'SELECT zitadel_user_id FROM app.users WHERE id = $1',
      [user.id],
    );
    const b = { ...a, userId: user.id, zitadelUserId: row!.zitadel_user_id };
    zitadel.users.get(b.zitadelUserId)!.status = 'active';
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.users SET status = 'active' WHERE id = ${b.userId}`),
    );

    // A separate identity operation already owns the tenant lease. The portal must refuse
    // rather than mutate the provider behind that operation's back.
    const usersStore = new SqlUsersStore(db);
    const leaseId = randomUUID();
    expect(await usersStore.claimFounderLease(scope.tenantId, leaseId, 300, 1000)).toBe(true);
    try {
      const count = zitadel.statusCalls.length;
      expect((await update(b.userId, { status: 'disabled' })).status).toBe(409);
      expect(zitadel.statusCalls).toHaveLength(count);
    } finally {
      await usersStore.releaseFounderLease(scope.tenantId, leaseId);
    }

    // Hold A's provider call before the mirror commits, then let B request the opposite removal.
    let entered!: () => void;
    let release!: () => void;
    const insideProvider = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pause = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deactivate = zitadel.deactivateUser.bind(zitadel);
    const spy = vi.spyOn(zitadel, 'deactivateUser').mockImplementationOnce(async (id) => {
      entered();
      await pause;
      await deactivate(id);
    });
    const first = update(b.userId, { status: 'disabled' }).then((res) => res);
    try {
      await insideProvider;
      portalPrincipal = b;
      expect((await update(a.userId, { status: 'disabled' })).status).toBe(409);
    } finally {
      release();
      await first;
      spy.mockRestore();
    }
    expect((await first).status).toBe(200);
    // B's stale principal must still not remove the company's only active admin.
    expect((await update(a.userId, { status: 'disabled' })).status).toBe(409);
    expect(zitadel.users.get(a.zitadelUserId)?.status).toBe('active');
    expect(zitadel.users.get(b.zitadelUserId)?.status).toBe('inactive');
    portalPrincipal = a;
    const list = PortalCompanyUserSchema.array().parse((await request(baseUrl).get(endpoint)).body);
    expect(
      list.filter((u) => u.role === 'customer_admin' && u.status === 'active').map((u) => u.id),
    ).toEqual([a.userId]);
    portalPrincipal = null;
  }, 15000);

  it('hides other company and staff users, protects self, and refuses strict-body violations', async () => {
    const a = await adminCompany();
    const b = await adminCompany();
    portalPrincipal = a;
    const hidden = await update(randomUUID(), { role: 'customer_user' });
    expect(hidden.status).toBe(404);
    for (const id of [b.userId, founder]) {
      const result = await update(id, { role: 'customer_user' });
      expect(result.status).toBe(404);
      expect((result.body as { error: { message: string } }).error.message).toBe(
        (hidden.body as { error: { message: string } }).error.message,
      );
    }
    expect(
      PortalCompanyUserSchema.array()
        .parse((await request(baseUrl).get(endpoint)).body)
        .map((u) => u.id),
    ).toEqual([a.userId]);
    expect((await update(a.userId, { role: 'customer_user' })).status).toBe(409);
    expect((await update(a.userId, { status: 'disabled' })).status).toBe(409);
    // A second request can retain the principal built before the other administrator lost access.
    portalPrincipal = { ...a, userId: randomUUID(), zitadelUserId: 'stale-admin' };
    expect((await update(a.userId, { status: 'disabled' })).status).toBe(409);
    expect((await update(a.userId, { role: 'customer_user' })).status).toBe(409);
    portalPrincipal = a;
    for (const extra of [{ role: 'founder' }, { orgId: b.idpOrgId }, { partyId: b.partyId }]) {
      expect((await invite({ ...inviteBody, ...extra })).status).toBe(400);
    }
    portalPrincipal = null;
  });
  describe('cancel invitation', () => {
    /** An admin's company with one invited colleague: the colleague's row id and ZITADEL id. */
    async function invitedColleague(): Promise<{ admin: Principal; id: string; zId: string }> {
      const admin = await adminCompany();
      portalPrincipal = admin;
      const invited = await invite();
      expect(invited.status).toBe(201);
      const { id } = PortalCompanyUserSchema.parse(invited.body);
      const [mirror] = await rows<{ zitadel_user_id: string }>(
        'SELECT zitadel_user_id FROM app.users WHERE id = $1',
        [id],
      );
      return { admin, id, zId: mirror!.zitadel_user_id };
    }
    const authzVersion = async () =>
      (
        await rows<{ version: string }>(
          'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
          [scope.tenantId],
        )
      )[0]?.version;

    afterEach(() => {
      portalPrincipal = null;
    });

    it('deletes the ZITADEL user and the row with its role, audited, and bumps authz', async () => {
      const { admin, id, zId } = await invitedColleague();
      const before = await authzVersion();

      const response = await cancelInvite(id);

      expect(response.status, JSON.stringify(response.body)).toBe(204);
      expect(zitadel.deleted).toContain(zId);
      expect(zitadel.users.has(zId)).toBe(false);
      expect(await rows('SELECT id FROM app.users WHERE id = $1', [id])).toEqual([]);
      expect(await rows('SELECT role_key FROM app.user_roles WHERE user_id = $1', [id])).toEqual(
        [],
      );
      expect(Number(await authzVersion())).toBeGreaterThan(Number(before));
      const events = await ownerPool.query<{ meta: unknown }>(
        `SELECT meta FROM audit.audit_events
          WHERE actor_id = $1 AND entity_id = $2 AND action = 'portal.company_user.invite_cancelled'`,
        [admin.userId, admin.partyId],
      );
      expect(events.rows.map((r) => r.meta)).toEqual([
        expect.objectContaining({ userId: id, zitadelUserId: zId, removed: 'deleted' }),
      ]);
      expect(
        PortalCompanyUserSchema.array()
          .parse((await request(baseUrl).get(endpoint)).body)
          .map((u) => u.id),
      ).toEqual([admin.userId]);
    });

    it('refuses 409 invite_accepted for an accepted or disabled colleague, without touching ZITADEL', async () => {
      const { id, zId } = await invitedColleague();
      zitadel.enrolled.add(zId);
      await withTx(db, scope, systemActor('test'), (tx) =>
        tx.execute(sql`UPDATE app.users SET status = 'active' WHERE id = ${id}`),
      );
      const accepted = await cancelInvite(id);
      expect(accepted.status).toBe(409);
      expect(accepted.body).toMatchObject({
        error: {
          code: 'invite_accepted',
          message: 'This person has already accepted their invitation.',
        },
      });
      await withTx(db, scope, systemActor('test'), (tx) =>
        tx.execute(sql`UPDATE app.users SET status = 'inactive' WHERE id = ${id}`),
      );
      expect((await cancelInvite(id)).status).toBe(409);
      expect(zitadel.deleted).not.toContain(zId);
      expect(zitadel.users.has(zId)).toBe(true);
    });

    it('refuses 409 an active colleague who has made a request, even with no sign-in method left, deleting nothing', async () => {
      const { id, zId } = await invitedColleague();
      await withTx(db, scope, systemActor('test'), (tx) =>
        tx.execute(
          sql`UPDATE app.users SET status = 'active', last_active_at = now() WHERE id = ${id}`,
        ),
      );

      expect((await cancelInvite(id)).status).toBe(409);
      expect(zitadel.users.has(zId)).toBe(true);
      expect(zitadel.deleted).not.toContain(zId);
    });

    it('cancels an active colleague who never enrolled (disabled, then enabled before accepting)', async () => {
      const { id, zId } = await invitedColleague();
      await withTx(db, scope, systemActor('test'), (tx) =>
        tx.execute(sql`UPDATE app.users SET status = 'active' WHERE id = ${id}`),
      );

      expect((await cancelInvite(id)).status).toBe(204);
      expect(zitadel.users.has(zId)).toBe(false);
      expect(await rows('SELECT id FROM app.users WHERE id = $1', [id])).toEqual([]);
    });

    it('refuses 409 an invited colleague who already set a sign-in method, deleting nothing', async () => {
      const { id, zId } = await invitedColleague();
      zitadel.enrolled.add(zId);

      const response = await cancelInvite(id);

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ error: { code: 'invite_accepted' } });
      expect(zitadel.deleted).not.toContain(zId);
      expect(await rows('SELECT status FROM app.users WHERE id = $1', [id])).toEqual([
        { status: 'invited' },
      ]);
    });

    it('finishes on retry after ZITADEL already deleted the user', async () => {
      const { id, zId } = await invitedColleague();
      // An earlier attempt deleted the ZITADEL user, then its database write failed.
      zitadel.users.delete(zId);

      expect((await cancelInvite(id)).status).toBe(204);
      expect(zitadel.deleted).not.toContain(zId);
      expect(await rows('SELECT id FROM app.users WHERE id = $1', [id])).toEqual([]);
    });

    it('closes the row instead when a record already points at the colleague', async () => {
      const { admin, id } = await invitedColleague();
      await withTx(db, scope, systemActor('test'), (tx) =>
        tx.execute(
          sql`INSERT INTO app.notifications (tenant_id, organization_id, user_id, title, body, link, dedupe_key)
              VALUES (${scope.tenantId}, ${scope.organizationId}, ${id}, 'Welcome', 'Hello', '/inbox', 'welcome')`,
        ),
      );

      expect((await cancelInvite(id)).status).toBe(204);

      expect(await rows('SELECT status FROM app.users WHERE id = $1', [id])).toEqual([
        { status: 'inactive' },
      ]);
      expect(await rows('SELECT role_key FROM app.user_roles WHERE user_id = $1', [id])).toEqual(
        [],
      );
      const events = await ownerPool.query<{ meta: unknown }>(
        `SELECT meta FROM audit.audit_events
          WHERE actor_id = $1 AND entity_id = $2 AND action = 'portal.company_user.invite_cancelled'`,
        [admin.userId, admin.partyId],
      );
      expect(events.rows.map((r) => r.meta)).toEqual([
        expect.objectContaining({ userId: id, removed: 'closed' }),
      ]);

      // A retry whose first answer was lost: the closed row has no portal role, so it is no longer a company user.
      expect((await cancelInvite(id)).status).toBe(404);
    });

    it('answers 404 and deletes nothing when the ZITADEL user sits in another org', async () => {
      const { id, zId } = await invitedColleague();
      zitadel.users.get(zId)!.orgId = 'some-other-org';

      expect((await cancelInvite(id)).status).toBe(404);
      expect(zitadel.deleted).not.toContain(zId);
      expect(await rows('SELECT status FROM app.users WHERE id = $1', [id])).toEqual([
        { status: 'invited' },
      ]);
    });

    it('answers 404 for a user of another company and for staff', async () => {
      const other = await invitedColleague();
      portalPrincipal = await adminCompany();
      expect((await cancelInvite(other.id)).status).toBe(404);
      expect((await cancelInvite(founder)).status).toBe(404);
      expect(zitadel.deleted).not.toContain(other.zId);
    });
  });
});
