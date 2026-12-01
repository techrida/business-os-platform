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
  EmployeeCostRateDtoSchema,
  ErrorBodySchema,
  WorkdaySettingsDtoSchema,
  type Permission,
} from '@bos/contracts';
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
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { can, type DenyReason } from '../../platform/authz/can';
import { CAN_KEY } from '../../platform/authz/decorators';
import { DB } from '../../platform/db/db.module';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { CostRatesService } from './cost-rates.service';
import { setUp, type Harness } from './test/harness';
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

/** The route-level half of TenancyInterceptor.enforce: an unmarked route or a missing grant is refused. */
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
    const decision = can(this.caller.current().principal, action);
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

  const moduleRef = await Test.createTestingModule({ imports: [TestDbModule, TimesheetsModule] })
    .overrideModule(ApprovalsModule)
    .useModule(TestApprovalsModule)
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
});
