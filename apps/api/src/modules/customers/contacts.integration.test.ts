// Integration tests of the C31 contact routes (edit, remove) and the reminder opt-out on a real Postgres
// (Testcontainers, needs Docker). Same setup as customers.integration.test.ts: real migrations, controllers behind
// the production body parser and error filter, services, withTx and audit; faked request context and authz.assert,
// which still runs the real pure can() on a fake principal.
// Run: pnpm --filter @bos/api exec vitest run src/modules/customers/contacts.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  ContactDtoSchema,
  CustomerDtoSchema,
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { activities, createStaffUser, createTenantWithEntity } from '@bos/db';
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NextFunction, Request, Response } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import type { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { tenantScopedPool, type Db } from '../../platform/db/db.module';
import { runWithTenantScope } from '../../platform/db/tenant-scope';
import { systemActor, withTx } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { CustomerContactsController } from './contacts.controller';
import { CustomerContactsService } from './contacts.service';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
const now = new Date('2026-12-05T04:00:00Z');

type Tenant = { tenantId: string; organizationId: string; idpOrgId: string; userId: string };
let a: Tenant;
let b: Tenant;

const current: { tenant: Tenant; grants: Map<Permission, Scope> } = {
  tenant: undefined as never,
  grants: new Map(),
};
const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const as = (tenant: Tenant, role: RoleKey = 'sales') => {
  current.tenant = tenant;
  current.grants = grantsOf(role);
};

const principalNow = (): Principal => ({
  userId: current.tenant.userId,
  zitadelUserId: `z-${current.tenant.userId}`,
  tenantId: current.tenant.tenantId,
  organizationId: current.tenant.organizationId,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: current.tenant.idpOrgId,
  roles: ['sales'],
  departmentId: null,
  status: 'active',
  grants: current.grants,
});
const caller = {
  current: () => ({
    scope: { tenantId: current.tenant.tenantId, organizationId: current.tenant.organizationId },
    actor: { kind: 'user' as const, id: current.tenant.userId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const d = can(principalNow(), action, ref);
    if (!d.allowed) {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
    }
  },
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  db = drizzle({ client: tenantScopedPool(appPool) });

  const tenant = async (code: string): Promise<Tenant> => {
    const t = await createTenantWithEntity(appPool, { code });
    const { userId } = await createStaffUser(appPool, { ...t });
    return { ...t, userId };
  };
  a = await tenant('TA');
  b = await tenant('TB');

  const audit = new AuditService(db);
  const customers = new CustomersService(
    db,
    new NumberingService(),
    authz as unknown as AuthzService,
    caller,
    audit,
    () => now,
  );
  const contacts = new CustomerContactsService(
    db,
    authz as unknown as AuthzService,
    caller,
    audit,
    customers,
    () => now,
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [CustomersController, CustomerContactsController],
    providers: [
      { provide: CustomersService, useValue: customers },
      { provide: CustomerContactsService, useValue: contacts },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  // The fake caller stands in for the tenancy interceptor; scope each HTTP request to that caller's tenant.
  app.use((_req: Request, _res: Response, next: NextFunction) =>
    runWithTenantScope(current.tenant.tenantId, next),
  );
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
  as(a);
});

// ---------------------------------------------------------------------------------------------- helpers

let keySeq = 0;
const newKey = () => `c31-key-${++keySeq}`;
const errorOf = (body: unknown) => ErrorBodySchema.parse(body).error;

/** A Nepal customer with its first contact (the main one, with an email). */
async function createCustomer() {
  const res = await request(baseUrl)
    .post('/v1/customers')
    .set('Idempotency-Key', newKey())
    .send({
      legalName: `Customer ${randomUUID().slice(0, 8)} Pvt. Ltd.`,
      country: 'NP',
      address: { line: 'Ring Road', city: 'Kathmandu' },
      contact: {
        fullName: 'Main Contact',
        email: `main-${randomUUID().slice(0, 8)}@example.com`,
        country: 'NP',
        phones: [],
      },
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return CustomerDtoSchema.parse(res.body);
}

async function listContacts(customerId: string) {
  const res = await request(baseUrl).get(`/v1/customers/${customerId}/contacts`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return ContactDtoSchema.array().parse(res.body);
}

async function addContact(customerId: string, fullName = 'Second Contact') {
  const res = await request(baseUrl)
    .post(`/v1/customers/${customerId}/contacts`)
    .set('Idempotency-Key', newKey())
    .send({ fullName, country: 'NP', phones: [] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return ContactDtoSchema.parse(res.body);
}

/** A customer with its main contact M and a second contact B. */
async function customerWithTwo() {
  const customer = await createCustomer();
  const [main] = await listContacts(customer.id);
  const second = await addContact(customer.id);
  return { customer, main: main!, second };
}

const patchContact = (customerId: string, contactId: string, body: unknown) =>
  request(baseUrl)
    .patch(`/v1/customers/${customerId}/contacts/${contactId}`)
    .send(body as object);
const removeContact = (customerId: string, contactId: string, body: unknown) =>
  request(baseUrl)
    .post(`/v1/customers/${customerId}/contacts/${contactId}/remove`)
    .send(body as object);
const putOptOut = (customerId: string, body: unknown) =>
  request(baseUrl)
    .put(`/v1/customers/${customerId}/reminders-opt-out`)
    .send(body as object);

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    `SELECT action FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 ORDER BY id`,
    [a.tenantId, entityId],
  );
  return rows.map((r) => r.action);
}

// ---------------------------------------------------------------------------------------------- tests

describe('edit a contact (C31)', () => {
  it("edits a contact's name, title, email and billing flag, audited, and refuses a stale version", async () => {
    const { customer, second } = await customerWithTwo();
    const body = {
      expectedVersion: 1,
      title: 'Accounts',
      receivesBilling: true,
      email: 'acc@example.com',
    };
    const res = await patchContact(customer.id, second.id, body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const dto = ContactDtoSchema.parse(res.body);
    expect(dto).toMatchObject({
      id: second.id,
      title: 'Accounts',
      receivesBilling: true,
      email: 'acc@example.com',
      removedAt: null,
      version: 2,
    });
    expect(await auditActions(second.id)).toContain('customer_contact.updated');

    const stale = await patchContact(customer.id, second.id, body);
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    expect(errorOf(stale.body).code).toBe('conflict');
  });

  it('moves the main contact when another one is made main', async () => {
    const { customer, main, second } = await customerWithTwo();
    const res = await patchContact(customer.id, second.id, { expectedVersion: 1, isPrimary: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(ContactDtoSchema.parse(res.body).isPrimary).toBe(true);

    const list = await listContacts(customer.id);
    expect(list.map((c) => [c.id, c.isPrimary])).toEqual([
      [second.id, true],
      [main.id, false],
    ]);
  });

  it('does not let the main contact stop being primary (409 last_primary_contact)', async () => {
    const { customer, main } = await customerWithTwo();
    const unmarked = await patchContact(customer.id, main.id, {
      expectedVersion: 1,
      isPrimary: false,
    });
    expect(unmarked.status, JSON.stringify(unmarked.body)).toBe(409);
    expect(errorOf(unmarked.body).code).toBe('last_primary_contact');

    const after = (await listContacts(customer.id)).find((c) => c.id === main.id);
    expect(after).toEqual(main);
  });

  it('removing the main contact promotes the next live contact (Q-2)', async () => {
    const { customer, main, second } = await customerWithTwo();
    const removed = await removeContact(customer.id, main.id, { expectedVersion: 1 });
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);
    const list = await listContacts(customer.id);
    expect(list.map((c) => [c.id, c.isPrimary])).toEqual([[second.id, true]]);
  });
});

describe('remove a contact (C31)', () => {
  it('removes a contact: gone from the list, row kept for records that name it', async () => {
    const { customer, second } = await customerWithTwo();
    const [activity] = await withTx(db, a, systemActor('test'), (tx) =>
      tx
        .insert(activities)
        .values({
          tenantId: a.tenantId,
          organizationId: a.organizationId,
          kind: 'note',
          subject: 'Met B',
          // An activity names one subject (activities_one_subject_check): here the contact.
          contactId: second.id,
        })
        .returning({ id: activities.id }),
    );

    const res = await removeContact(customer.id, second.id, { expectedVersion: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect((await listContacts(customer.id)).map((c) => c.id)).not.toContain(second.id);

    const { rows } = await ownerPool.query<{
      full_name: string;
      removed_at: Date | null;
      removed_by: string | null;
      receives_billing: boolean;
    }>(
      'SELECT full_name, removed_at, removed_by, receives_billing FROM app.party_contacts WHERE id = $1',
      [second.id],
    );
    expect(rows[0]?.full_name).toBe('Second Contact');
    expect(rows[0]?.removed_at).toBeInstanceOf(Date);
    expect(rows[0]?.removed_by).toBe(a.userId);
    expect(rows[0]?.receives_billing).toBe(false);

    const named = await ownerPool.query<{ contact_id: string }>(
      'SELECT contact_id FROM app.activities WHERE id = $1',
      [activity!.id],
    );
    expect(named.rows[0]?.contact_id).toBe(second.id);

    const again = await removeContact(customer.id, second.id, { expectedVersion: 2 });
    expect(again.status, JSON.stringify(again.body)).toBe(409);
    expect(errorOf(again.body).code).toBe('contact_removed');
    const edit = await patchContact(customer.id, second.id, { expectedVersion: 2, title: 'X' });
    expect(edit.status, JSON.stringify(edit.body)).toBe(409);
    expect(errorOf(edit.body).code).toBe('contact_removed');
  });

  it('refuses removing the last live contact (409, Q-2)', async () => {
    const customer = await createCustomer();
    const [main] = await listContacts(customer.id);
    const res = await removeContact(customer.id, main!.id, { expectedVersion: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(errorOf(res.body).message).toMatch(/at least one contact/);
    expect(await listContacts(customer.id)).toHaveLength(1);
  });
});

describe('reminder opt-out (C31)', () => {
  it('sets the reminder opt-out with a reason, for a finance grant only', async () => {
    const customer = await createCustomer();
    as(a, 'finance');
    const v = customer.version;

    const noReason = await putOptOut(customer.id, { optOut: true, expectedVersion: v });
    expect(noReason.status, JSON.stringify(noReason.body)).toBe(400);
    expect(errorOf(noReason.body).code).toBe('opt_out_reason_required');

    const set = await putOptOut(customer.id, {
      optOut: true,
      reason: 'Pays by standing order',
      expectedVersion: v,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toEqual({
      remindersOptOut: true,
      remindersOptOutReason: 'Pays by standing order',
    });

    const detail = await request(baseUrl).get(`/v1/customers/${customer.id}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body).toMatchObject({
      remindersOptOut: true,
      remindersOptOutReason: 'Pays by standing order',
      can: { optOutReminders: true },
    });
    expect(await auditActions(customer.id)).toContain('customer.reminders_opt_out_changed');

    const cleared = await putOptOut(customer.id, { optOut: false, expectedVersion: v + 1 });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(cleared.body).toEqual({ remindersOptOut: false, remindersOptOutReason: null });

    as(a, 'sales');
    const sales = await putOptOut(customer.id, { optOut: false, expectedVersion: v + 2 });
    expect(sales.status, JSON.stringify(sales.body)).toBe(403);
  });
});

describe('contact routes outside the customer (C31)', () => {
  it('answers 404 for a contact of another customer and a customer of another tenant', async () => {
    const { customer } = await customerWithTwo();
    const other = await customerWithTwo();

    const patchOther = await patchContact(customer.id, other.second.id, {
      expectedVersion: 1,
      title: 'X',
    });
    expect(patchOther.status, JSON.stringify(patchOther.body)).toBe(404);
    const removeOther = await removeContact(customer.id, other.second.id, { expectedVersion: 1 });
    expect(removeOther.status, JSON.stringify(removeOther.body)).toBe(404);

    as(b);
    const foreign = await customerWithTwo();
    as(a);
    const patchForeign = await patchContact(foreign.customer.id, foreign.second.id, {
      expectedVersion: 1,
      title: 'X',
    });
    expect(patchForeign.status, JSON.stringify(patchForeign.body)).toBe(404);
    const removeForeign = await removeContact(foreign.customer.id, foreign.second.id, {
      expectedVersion: 1,
    });
    expect(removeForeign.status, JSON.stringify(removeForeign.body)).toBe(404);
  });
});
