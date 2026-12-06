// Wiring test of EmployeesModule (P7 unit H02, tests W1 to W4): Nest builds the real module (its controller, the three
// services, the step-up provider, CryptoModule's cipher from the configured keyring, the profile tile registered on
// the work summary when the module starts) and serves the routes behind the production body parser and error filter
// on a real Postgres. Faked: the request store (a test caller replaces EmployeesCaller), the ID token verifier (it
// accepts FRESH_ID_TOKEN only), NotifyModule (its queue needs Valkey; the routes never notify), and the route check
// of TenancyInterceptor, which a small guard below repeats.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.module.integration.test.ts
import 'reflect-metadata';

import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { ErrorBodySchema, type Permission } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, employees } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  ForbiddenException,
  Global,
  Module,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { AuthModule } from '../../platform/auth/auth.module';
import type { AuthenticatedRequest } from '../../platform/auth/claims';
import { JwtVerifier } from '../../platform/auth/jwt-verifier';
import { can, type DenyReason } from '../../platform/authz/can';
import { CAN_KEY } from '../../platform/authz/decorators';
import type { Principal } from '../../platform/authz/principal';
import { AppConfig, FieldKeyring } from '../../platform/config/config';
import { DB, type Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { WorkSummaryService } from '../me/work-summary.service';
import { EmployeesCaller } from './employees.caller';
import { EmployeesController } from './employees.controller';
import { EmployeesModule } from './employees.module';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let hrUserId = '';
let idpOrgId = '';
let moduleRef: TestingModule;
let app: INestApplication;
let baseUrl: string;

const HR: Principal['grants'] = new Map([
  ['employee.directory.read', 'all'],
  ['employee.read', 'all'],
  ['employee.write', 'all'],
  ['employee.identifier.read', 'all'],
]);

const hrPrincipal = (): Principal => ({
  userId: hrUserId,
  zitadelUserId: 'z-hr-1',
  ...scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants: HR,
});

const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: hrUserId, correlationId: 'test-corr' },
    principal: hrPrincipal(),
  }),
};

/** An ID token the fake verifier accepts for its own user, signed in just now. Any other token is refused. */
const FRESH_ID_TOKEN = 'fresh.id.token';
const fakeVerifier = {
  verifyIdToken: (raw: string, sub: string) =>
    raw === FRESH_ID_TOKEN && sub.length > 0
      ? Promise.resolve({ sub, auth_time: Math.floor(Date.now() / 1000) })
      : Promise.reject(new Error('bad token')),
};

/**
 * The route-level half of TenancyInterceptor.enforce: an unmarked route or a missing grant is refused. Also sets
 * `req.auth` as AuthGuard would, so the step-up check sees the access token's user.
 */
class RouteGrantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (action === undefined) throw refused('no_permission');
    const { principal } = caller.current();
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    req.auth = { userId: principal.zitadelUserId, zitadelOrgId: 'unused', roles: [], tokenExp: 0 };
    const decision = can(principal, action);
    if (!decision.allowed) throw refused(decision.reason);
    return true;
  }
}

const refused = (reason: DenyReason) =>
  new ForbiddenException({ code: 'forbidden', reason, message: 'forbidden' });

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  hrUserId = (await createStaffUser(appPool, { ...scope, idpOrgId })).userId;

  // The real CryptoModule builds its cipher from AppConfig.FIELD_ENC_KEYS.
  @Global()
  @Module({
    providers: [
      { provide: DB, useValue: db },
      {
        provide: AppConfig,
        useValue: {
          FIELD_ENC_KEYS: new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]])),
        },
      },
    ],
    exports: [DB, AppConfig],
  })
  class TestPlatformModule {}

  // AuthModule needs AppConfig and installs the global AuthGuard; the verifier is all the step-up check uses.
  @Module({ providers: [{ provide: JwtVerifier, useValue: fakeVerifier }], exports: [JwtVerifier] })
  class TestAuthModule {}

  @Module({ providers: [{ provide: NotifyService, useValue: {} }], exports: [NotifyService] })
  class TestNotifyModule {}

  // WorkSummaryModule (H10) imports ApprovalsModule for the team block's inbox count; these routes never read it.
  @Module({ providers: [{ provide: ApprovalsService, useValue: {} }], exports: [ApprovalsService] })
  class TestApprovalsModule {}

  moduleRef = await Test.createTestingModule({ imports: [TestPlatformModule, EmployeesModule] })
    .overrideModule(AuthModule)
    .useModule(TestAuthModule)
    .overrideModule(NotifyModule)
    .useModule(TestNotifyModule)
    .overrideModule(ApprovalsModule)
    .useModule(TestApprovalsModule)
    .overrideProvider(EmployeesCaller)
    .useValue(caller)
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  app.useGlobalGuards(new RouteGrantGuard(app.get(Reflector)));
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

/** An active employee row written straight to the table, linked to `userId` when given; returns its id. */
async function insertEmployee(employeeNo: string, userId: string | null = null): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo,
        legalName: 'Anita Break',
        employmentType: 'permanent',
        status: 'active',
        joinDate: '2026-01-05',
        userId,
      })
      .returning({ id: employees.id });
    return row!.id;
  });
}

describe('EmployeesModule', () => {
  it('W1 the employees module compiles with its controller', () => {
    expect(moduleRef.get(EmployeesController)).toBeInstanceOf(EmployeesController);
  });

  it('W2 setting an identity number without a fresh sign-in is refused and writes nothing', async () => {
    const id = await insertEmployee('E-0002');
    for (const headers of [{}, { 'x-bos-id-token': 'stale' }]) {
      const res = await request(baseUrl)
        .put(`/v1/employees/${id}/identifiers/pan`)
        .set(headers)
        .send({ value: '123456789' });
      expect(res.status, JSON.stringify(res.body)).toBe(401);
      expect(ErrorBodySchema.parse(res.body).error.code).toBe('step_up_required');
    }
    const { rows } = await ownerPool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.employee_identifiers WHERE employee_id = $1',
      [id],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('W3 with a fresh sign-in the number is set and revealed', async () => {
    const id = await insertEmployee('E-0003');
    const set = await request(baseUrl)
      .put(`/v1/employees/${id}/identifiers/pan`)
      .set('x-bos-id-token', FRESH_ID_TOKEN)
      .send({ value: '123456789' });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toMatchObject({ kind: 'pan', last4: '6789' });

    const reveal = await request(baseUrl)
      .post(`/v1/employees/${id}/identifiers/pan/reveal`)
      .set('x-bos-id-token', FRESH_ID_TOKEN);
    expect(reveal.status, JSON.stringify(reveal.body)).toBe(200);
    expect(reveal.body).toEqual({ value: '123456789' });
  });

  it('W4 the profile tile is registered on the work summary', async () => {
    const id = await insertEmployee('E-0004', hrUserId);
    const tiles = await moduleRef.get(WorkSummaryService).tilesFor(hrPrincipal(), id);
    expect(tiles[0]?.key).toBe('profile');
  });

  it("W4 the profile tile shows only the caller's own record, to a caller who may read it", async () => {
    const otherUserId = (await createStaffUser(appPool, { ...scope, idpOrgId })).userId;
    const othersRecord = await insertEmployee('E-0005', otherUserId);
    const summary = moduleRef.get(WorkSummaryService);
    expect(await summary.tilesFor(hrPrincipal(), othersRecord)).toEqual([]);

    const noRead: Principal = {
      ...hrPrincipal(),
      userId: otherUserId,
      grants: new Map([['employee.directory.read', 'all']]),
    };
    expect(await summary.tilesFor(noRead, othersRecord)).toEqual([]);
    const ownRead: Principal = { ...noRead, grants: new Map([['employee.read', 'own']]) };
    expect((await summary.tilesFor(ownRead, othersRecord))[0]?.key).toBe('profile');
  });
});
