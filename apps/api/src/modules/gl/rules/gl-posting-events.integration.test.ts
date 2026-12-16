// The stored posting-event picker (P7 unit F34): real tenant-scoped queries, the HTTP route, and @Can read access.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/rules/gl-posting-events.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_ROLE_PERMISSIONS,
  PostingEventPickDtoSchema,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  type INestApplication,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { can } from '../../../platform/authz/can';
import { CAN_KEY } from '../../../platform/authz/decorators';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { type Actor, type TxScope, withTx } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import { GlPostingEventsController } from './gl-posting-events.controller';
import { PostingEventPickerService } from './posting-event-picker.service';

interface World {
  scope: TxScope;
  idpOrgId: string;
  finance: string;
  sales: string;
  actor: Actor;
}

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
let world: World;
let otherWorld: World;
let role: RoleKey = 'finance';

function principalNow(): Principal {
  const userId = role === 'sales' ? world.sales : world.finance;
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    ...world.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: world.idpOrgId,
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>,
  };
}

const caller = {
  current: () => ({
    scope: world.scope,
    actor: {
      ...world.actor,
      id: role === 'sales' ? world.sales : world.finance,
    },
    principal: principalNow(),
  }),
};

class RouteCanGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (action === undefined) throw new ForbiddenException({ code: 'no_permission' });
    const decision = can(principalNow(), action);
    if (!decision.allowed) throw new ForbiddenException({ code: decision.reason });
    return true;
  }
}

async function newWorld(): Promise<World> {
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const finance = (
    await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['finance'],
    })
  ).userId;
  const sales = (
    await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['sales'],
    })
  ).userId;
  return {
    scope,
    idpOrgId: tenant.idpOrgId,
    finance,
    sales,
    actor: { kind: 'user', id: finance, correlationId: `f34-picker:${randomUUID()}` },
  };
}

async function secondEntity(first: World): Promise<World> {
  const organizationId = randomUUID();
  await withTx(db, first.scope, first.actor, (tx) =>
    tx.execute(sql`
      INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
      VALUES (${organizationId}, ${first.scope.tenantId}, ${organizationId}, ${`E-${organizationId}`}, ${`E-${organizationId}`}, ${`E-${organizationId}`}, false)`),
  );
  const scope = { tenantId: first.scope.tenantId, organizationId };
  const finance = (
    await createStaffUser(appPool, {
      ...scope,
      idpOrgId: first.idpOrgId,
      roleKeys: ['finance'],
    })
  ).userId;
  const sales = (
    await createStaffUser(appPool, {
      ...scope,
      idpOrgId: first.idpOrgId,
      roleKeys: ['sales'],
    })
  ).userId;
  return {
    scope,
    idpOrgId: first.idpOrgId,
    finance,
    sales,
    actor: { kind: 'user', id: finance, correlationId: `f34-picker:${randomUUID()}` },
  };
}

async function recordInvoice(w: World, number: string): Promise<void> {
  const ledger = new LedgerService();
  await withTx(db, w.scope, w.actor, (tx) =>
    ledger.recordEvent(tx, w.scope, w.actor, {
      sourceType: 'tax_invoice',
      sourceId: randomUUID(),
      event: 'invoice_issued',
      payload: { number },
      accountingDate: '2026-08-17',
    }),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  world = await newWorld();
  otherWorld = await secondEntity(world);

  const moduleRef = await Test.createTestingModule({
    controllers: [GlPostingEventsController],
    providers: [
      {
        provide: PostingEventPickerService,
        useValue: new PostingEventPickerService(new TenantRunner(db), caller),
      },
      {
        provide: APP_GUARD,
        useFactory: (reflector: Reflector) => new RouteCanGuard(reflector),
        inject: [Reflector],
      },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await testDb?.drop();
});

describe('GET /v1/gl/posting-events', () => {
  it("lists the entity's events of one type, newest first, at most 25", async () => {
    role = 'finance';
    for (let n = 1; n <= 27; n += 1) {
      await recordInvoice(world, `INV-${String(n).padStart(3, '0')}`);
    }
    await withTx(db, world.scope, world.actor, async (tx) => {
      const ledger = new LedgerService();
      await ledger.recordEvent(tx, world.scope, world.actor, {
        sourceType: 'payment',
        sourceId: randomUUID(),
        event: 'payment_verified',
        payload: { number: 'PAY-001' },
        accountingDate: '2026-08-17',
      });
    });
    await recordInvoice(otherWorld, 'OTHER-001');

    const response = await request(baseUrl).get('/v1/gl/posting-events?eventType=invoice_issued');
    expect(response.status).toBe(200);
    const rows = PostingEventPickDtoSchema.array().parse(response.body);
    expect(rows).toHaveLength(25);
    expect(rows[0]).toMatchObject({
      eventType: 'invoice_issued',
      documentNumber: 'INV-027',
    });
    expect(rows.every((row) => row.eventType === 'invoice_issued')).toBe(true);
    expect(rows.some((row) => row.documentNumber === 'OTHER-001')).toBe(false);
    expect(rows[0]?.accountingDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('searches document numbers and treats wildcard characters literally', async () => {
    role = 'finance';
    const matches = await request(baseUrl).get(
      '/v1/gl/posting-events?eventType=invoice_issued&q=INV-00',
    );
    expect(matches.status).toBe(200);
    const matchingRows = PostingEventPickDtoSchema.array().parse(matches.body);
    expect(matchingRows.map((row) => row.documentNumber)).toEqual(
      Array.from({ length: 9 }, (_, i) => `INV-${String(9 - i).padStart(3, '0')}`),
    );

    const escaped = await request(baseUrl).get(
      '/v1/gl/posting-events?eventType=invoice_issued&q=%25',
    );
    expect(escaped.status).toBe(200);
    expect(PostingEventPickDtoSchema.array().parse(escaped.body)).toEqual([]);
  });

  it('requires gl.account.read and an event type', async () => {
    role = 'sales';
    const forbidden = await request(baseUrl).get('/v1/gl/posting-events?eventType=invoice_issued');
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toMatchObject({ code: 'no_permission' });

    role = 'finance';
    const missing = await request(baseUrl).get('/v1/gl/posting-events');
    expect(missing.status).toBe(400);
  });
});
