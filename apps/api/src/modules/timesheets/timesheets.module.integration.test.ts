// Wiring test of TimesheetsModule: Nest builds the real module (its controller, services and caller resolve by
// dependency injection), registers the timesheet_entry subject with ApprovalsService on start, and serves every
// route behind the production body parser and error filter on a real Postgres. Faked: the request store (the
// harness caller replaces TimesheetsCaller), the engine module (the harness's ApprovalsService stands in for
// ApprovalsModule, which needs notify and settings), and the route check of TenancyInterceptor, which a small guard
// below repeats: the handler's @Can, decided by can() on the caller's principal. The rules behind the routes are in
// the other *.integration.test.ts files here.
// Run: pnpm --filter @bos/api exec vitest run src/modules/timesheets/timesheets.module.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  BulkTimesheetDecisionResultSchema,
  EmployeeCostRateDtoSchema,
  ErrorBodySchema,
  WorkdaySettingsDtoSchema,
  type Permission,
} from '@bos/contracts';
import {
  createDepartment,
  createHiddenStaffUser,
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import {
  ForbiddenException,
  Global,
  Module,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { AuthModule } from '../../platform/auth/auth.module';
import type { AuthenticatedRequest } from '../../platform/auth/claims';
import { JwtVerifier } from '../../platform/auth/jwt-verifier';
import { ID_TOKEN_HEADER } from '../../platform/auth/step-up';
import { can, type DenyReason } from '../../platform/authz/can';
import { CAN_KEY } from '../../platform/authz/decorators';
import { DB } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { CostRatesService } from './cost-rates.service';
import { newProject, requestVersion, setUp, submittedEntry, type Harness } from './test/harness';
import { TimesheetEntriesService } from './timesheet-entries.service';
import { TimesheetEntrySubject } from './timesheet-entry.subject';
import { TimesheetsCaller } from './timesheets.caller';
import { TimesheetsController } from './timesheets.controller';
import { TimesheetsModule } from './timesheets.module';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const connect = (url: string) => {
  const pool = new Pool({ connectionString: url, max: 8 });
  return { pool, db: drizzle({ client: pool }), end: () => pool.end() };
};

let h: Harness;
let app: INestApplication;
let baseUrl: string;
const registered: unknown[] = [];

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
  constructor(
    private readonly reflector: Reflector,
    private readonly caller: TimesheetsCaller,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (action === undefined) throw refused('no_permission');
    const { principal } = this.caller.current();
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
  h = await setUp(connect);
  // The harness already registered the subject on this engine and the registry refuses a duplicate, so the
  // module's registration is recorded here instead of reaching the registry.
  const spy = vi.spyOn(h.approvals, 'registerSubject').mockImplementation((subject) => {
    registered.push(subject);
  });

  @Global()
  @Module({ providers: [{ provide: DB, useValue: h.db }], exports: [DB] })
  class TestDbModule {}

  @Module({
    providers: [{ provide: ApprovalsService, useValue: h.approvals }],
    exports: [ApprovalsService],
  })
  class TestApprovalsModule {}

  // AuthModule needs AppConfig and installs the global AuthGuard; the verifier is all the step-up check uses.
  @Module({ providers: [{ provide: JwtVerifier, useValue: fakeVerifier }], exports: [JwtVerifier] })
  class TestAuthModule {}

  // EmployeesCoreModule imports NotifyModule, which registers a queue: the line manager lookup is all that is used.
  @Module({
    providers: [{ provide: ReportingLineService, useValue: new ReportingLineService() }],
    exports: [ReportingLineService],
  })
  class TestEmployeesCoreModule {}

  const moduleRef = await Test.createTestingModule({ imports: [TestDbModule, TimesheetsModule] })
    .overrideModule(ApprovalsModule)
    .useModule(TestApprovalsModule)
    .overrideModule(AuthModule)
    .useModule(TestAuthModule)
    .overrideModule(EmployeesCoreModule)
    .useModule(TestEmployeesCoreModule)
    .overrideProvider(TimesheetsCaller)
    .useValue(h.caller)
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  app.useGlobalGuards(new RouteGrantGuard(app.get(Reflector), h.caller));
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
  spy.mockRestore();
});

afterAll(async () => {
  await app?.close();
  await h?.done();
});

const errorOf = (body: unknown) => ErrorBodySchema.parse(body).error;

describe('TimesheetsModule wiring', () => {
  it('resolves the controller and both services, and registers the timesheet_entry subject once on start', () => {
    expect(app.get(TimesheetsController)).toBeInstanceOf(TimesheetsController);
    expect(app.get(CostRatesService)).toBeInstanceOf(CostRatesService);
    expect(app.get(TimesheetEntriesService)).toBeInstanceOf(TimesheetEntriesService);
    expect(registered).toHaveLength(1);
    expect(registered[0]).toBeInstanceOf(TimesheetEntrySubject);
  });

  it('marks every route with its grant', () => {
    const expected: Record<keyof TimesheetsController, Permission> = {
      listRates: 'cost_rate.read',
      listCostRatePeople: 'cost_rate.read',
      createRate: 'cost_rate.write',
      endRate: 'cost_rate.write',
      getSettings: 'timesheet.read',
      updateSettings: 'cost_rate.write',
      listEntries: 'timesheet.read',
      getEntry: 'timesheet.read',
      createEntry: 'timesheet.write',
      updateEntry: 'timesheet.write',
      deleteEntry: 'timesheet.write',
      submitEntries: 'timesheet.submit',
      decide: 'timesheet.read',
      rollup: 'project.read',
    };
    const reflector = app.get(Reflector);
    const routes = Object.getOwnPropertyNames(TimesheetsController.prototype).filter(
      (name) => name !== 'constructor',
    );
    // A new route without a row here fails, so no handler goes out without its grant being checked.
    expect(routes.sort()).toEqual(Object.keys(expected).sort());
    const actual = Object.fromEntries(
      routes.map((name) => {
        const handler: unknown = Reflect.get(TimesheetsController.prototype, name);
        return [
          name,
          typeof handler === 'function'
            ? reflector.get<Permission | undefined>(CAN_KEY, handler)
            : undefined,
        ];
      }),
    );
    expect(actual).toEqual(expected);
  });
});

describe('TimesheetsController over HTTP', () => {
  it('403s an employee on the cost rate card before the service runs', async () => {
    h.as(h.U.emp, 'operations_officer');
    const list = vi.spyOn(app.get(CostRatesService), 'list');
    const res = await request(baseUrl).get(`/v1/timesheets/cost-rates?userId=${h.U.emp}`);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(errorOf(res.body)).toMatchObject({ code: 'forbidden', reason: 'no_permission' });
    expect(list).not.toHaveBeenCalled();
    list.mockRestore();
  });

  it('lists only active staff of the acting entity, sorted by name, with role text and no private fields', async () => {
    const { departmentId } = await createDepartment(h.appPool, { ...h.scope, name: 'Engineering' });
    const asha = await h.newStaff('operations_officer', departmentId);
    const zed = await h.newStaff('operations_officer');
    const inactive = await h.newStaff('operations_officer');
    const nameless = await h.newStaff('operations_officer');
    const machine = await h.newStaff('operations_officer');
    const party = await createParty(h.appPool, { ...h.scope, kind: 'customer' });
    const portal = await createPortalUser(h.appPool, {
      tenantId: h.scope.tenantId,
      idpOrgId: party.idpOrgId,
    });
    const otherEntity = randomUUID();
    const otherScope = { ...h.scope, organizationId: otherEntity };
    await withTx(h.db, otherScope, systemActor('test'), (tx) =>
      tx.execute(sql`INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
        VALUES (${otherEntity}, ${h.scope.tenantId}, ${otherEntity}, 'E2', 'Entity two', 'Entity two', false)`),
    );
    const { rows } = await h.db.execute<{ idp_org_id: string }>(
      sql`SELECT idp_org_id FROM app.users WHERE id = ${h.U.fin}`,
    );
    const otherStaff = await createStaffUser(h.appPool, {
      ...otherScope,
      idpOrgId: rows[0]!.idp_org_id,
    });
    const otherTenant = await createTenantWithEntity(h.appPool);
    const tenantStaff = await createStaffUser(h.appPool, otherTenant);
    await withTx(h.db, h.scope, systemActor('test'), async (tx) => {
      await tx.execute(sql`UPDATE app.users SET display_name = 'Asha' WHERE id = ${asha}`);
      await tx.execute(sql`UPDATE app.users SET display_name = 'Zed' WHERE id = ${zed}`);
      await tx.execute(sql`UPDATE app.users SET status = 'inactive' WHERE id = ${inactive}`);
      await tx.execute(sql`UPDATE app.users SET display_name = NULL WHERE id = ${nameless}`);
      await tx.execute(sql`UPDATE app.users SET email = NULL WHERE id = ${machine}`);
      await tx.execute(
        sql`UPDATE app.user_entities SET job_title = 'Developer' WHERE user_id = ${asha}`,
      );
      // Even a portal account with an entity membership is not internal staff.
      await tx.execute(sql`INSERT INTO app.user_entities (tenant_id, organization_id, user_id)
        VALUES (${h.scope.tenantId}, ${h.scope.organizationId}, ${portal.userId})`);
    });

    for (const [caller, role] of [
      [h.U.fin, 'finance'],
      [h.U.mgmt, 'management'],
    ] as const) {
      h.as(caller, role);
      const res = await request(baseUrl).get('/v1/timesheets/cost-rates/people');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const people = res.body as { userId: string; displayName: string; role: string | null }[];
      expect(people.map((person) => person.userId).sort()).toEqual(
        [...Object.values(h.U), asha, zed, nameless].sort(),
      );
      expect(people.find((person) => person.userId === asha)).toEqual({
        userId: asha,
        displayName: 'Asha',
        role: 'Developer · Engineering',
      });
      expect(people.find((person) => person.userId === zed)).toEqual({
        userId: zed,
        displayName: 'Zed',
        role: null,
      });
      expect(people.find((person) => person.userId === nameless)).toEqual({
        userId: nameless,
        displayName: 'Unnamed user',
        role: null,
      });
      for (const person of people) {
        expect(Object.keys(person).sort()).toEqual(['displayName', 'role', 'userId']);
      }
      expect(people.map((person) => person.displayName)).toEqual(
        people.map((person) => person.displayName).sort((a, b) => a.localeCompare(b)),
      );
      expect(people.map((person) => person.userId)).not.toContain(inactive);
      expect(people.map((person) => person.userId)).not.toContain(portal.userId);
      expect(people.map((person) => person.userId)).not.toContain(otherStaff.userId);
      expect(people.map((person) => person.userId)).not.toContain(tenantStaff.userId);
    }
  });

  it('lists a hidden user (the first-instance admin) flagged hidden, so their rate card stays reachable', async () => {
    const { rows } = await h.db.execute<{ idp_org_id: string }>(
      sql`SELECT idp_org_id FROM app.users WHERE id = ${h.U.fin}`,
    );
    const hidden = await createHiddenStaffUser(h.appPool, {
      ...h.scope,
      idpOrgId: rows[0]!.idp_org_id,
      hiddenReason: 'first_instance_admin',
    });
    h.as(h.U.fin, 'finance');
    const res = await request(baseUrl).get('/v1/timesheets/cost-rates/people');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const people = res.body as { userId: string; hidden?: boolean }[];
    const shown = people.find((p) => p.userId === h.U.emp);
    expect(shown).toBeDefined();
    expect(shown).not.toHaveProperty('hidden');
    expect(people.find((p) => p.userId === hidden.userId)).toMatchObject({ hidden: true });
  });

  it('refuses the cost rate people picker without cost_rate.read', async () => {
    h.as(h.U.emp, 'operations_officer');
    const res = await request(baseUrl).get('/v1/timesheets/cost-rates/people');
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(errorOf(res.body)).toMatchObject({ code: 'forbidden', reason: 'no_permission' });
  });

  it('400s a write without an Idempotency-Key and a malformed body or query', async () => {
    h.as(h.U.fin, 'finance');
    const rate = {
      userId: h.U.emp,
      effectiveFrom: '2026-01-01',
      currency: 'NPR',
      hourlyRate: '500',
    };
    const noKey = await request(baseUrl).post('/v1/timesheets/cost-rates').send(rate);
    expect(noKey.status, JSON.stringify(noKey.body)).toBe(400);

    const badWorkday = await request(baseUrl)
      .put('/v1/timesheets/settings')
      .set('Idempotency-Key', randomUUID())
      .send({ workdayHours: '25' });
    expect(badWorkday.status, JSON.stringify(badWorkday.body)).toBe(400);

    const badQuery = await request(baseUrl).get('/v1/timesheets/entries?who=everyone');
    expect(badQuery.status, JSON.stringify(badQuery.body)).toBe(400);

    const badVersion = await request(baseUrl)
      .delete(`/v1/timesheets/entries/${randomUUID()}?expectedVersion=0`)
      .set('Idempotency-Key', randomUUID());
    expect(badVersion.status, JSON.stringify(badVersion.body)).toBe(400);

    const returnWithoutReason = await request(baseUrl)
      .post('/v1/timesheets/decisions')
      .send({
        decision: 'return',
        items: [{ approvalRequestId: randomUUID(), expectedVersion: 1 }],
      });
    expect(returnWithoutReason.status, JSON.stringify(returnWithoutReason.body)).toBe(400);
  });

  it('serves the happy path: Finance adds a rate, an employee reads the workday and lists entries', async () => {
    h.as(h.U.fin, 'finance');
    const created = await request(baseUrl)
      .post('/v1/timesheets/cost-rates')
      .set('Idempotency-Key', randomUUID())
      .send({ userId: h.U.emp2, effectiveFrom: '2026-01-01', currency: 'NPR', hourlyRate: '600' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(EmployeeCostRateDtoSchema.parse(created.body)).toMatchObject({
      userId: h.U.emp2,
      hourlyRate: '600.000000',
      effectiveTo: null,
    });

    h.as(h.U.emp, 'operations_officer');
    const settings = await request(baseUrl).get('/v1/timesheets/settings');
    expect(settings.status, JSON.stringify(settings.body)).toBe(200);
    expect(WorkdaySettingsDtoSchema.parse(settings.body).workdayHours).toMatch(/^\d+\.\d{2}$/);

    const entries = await request(baseUrl).get('/v1/timesheets/entries');
    expect(entries.status, JSON.stringify(entries.body)).toBe(200);
    expect(entries.body).toEqual([]);
    expect(entries.headers['x-total-count']).toBe('0');
  });

  it('asks the bulk decision for a recent sign-in where the inbox would, from the ID token header', async () => {
    const project = await newProject(h, { pm: h.U.pm, members: [h.U.emp], status: 'active' });
    const { requestId } = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    // A version newer than the request's: the inbox route asks for step-up (needsStepUp), and so must this one.
    const ahead = {
      approvalRequestId: requestId,
      expectedVersion: (await requestVersion(h, requestId)) + 1,
    };
    h.as(h.U.head, 'operations_officer');
    const decide = (idToken?: string) => {
      const post = request(baseUrl).post('/v1/timesheets/decisions');
      return (idToken === undefined ? post : post.set(ID_TOKEN_HEADER, idToken)).send({
        decision: 'approve',
        items: [ahead],
      });
    };

    const without = await decide();
    expect(without.status, JSON.stringify(without.body)).toBe(200);
    expect(BulkTimesheetDecisionResultSchema.parse(without.body).results).toEqual([
      {
        approvalRequestId: requestId,
        outcome: 'refused',
        message: 'Sign in again to approve this step',
      },
    ]);

    // With a fresh sign-in the check passes and the engine answers for itself: the version is not the request's.
    const signedIn = await decide(FRESH_ID_TOKEN);
    expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200);
    expect(BulkTimesheetDecisionResultSchema.parse(signedIn.body).results).toEqual([
      { approvalRequestId: requestId, outcome: 'stale' },
    ]);
  });
});
