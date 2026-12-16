// Integration tests of the payroll-inputs HTTP routes (P7 H23, A1 to A3). Real Postgres, migrations, services and a
// Nest HTTP app carrying the real controller; the route-level permission check is a small guard that reads the
// handler's @Can metadata and calls can() on the world caller's principal (no sign-in in integration tests).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/payroll-inputs-api.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  PayrollRegisterDetailDtoSchema,
  PayrollRegisterDtoSchema,
  type Permission,
} from '@bos/contracts';
import { attendancePeriods, createStaffUser, scoped } from '@bos/db';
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
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../app.setup';
import { AuditService } from '../../platform/audit/audit.service';
import { can, type DenyReason } from '../../platform/authz/can';
import { RoleCache } from '../../platform/authz/role-cache';
import { CAN_KEY } from '../../platform/authz/decorators';
import { DB } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import {
  PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE,
  PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC,
} from '../access-settings/access-catalogue';
import { ApprovalsAdminService } from '../approvals/admin.service';
import { ApprovalsService } from '../approvals/requests.service';
import { AttendancePeriodsAdminService } from '../attendance/periods/periods-admin.service';
import { PeriodReopenSubject } from '../attendance/periods/period-reopen.subject';
import { AttendancePeriodsService } from '../attendance/periods/periods.service';
import type { AttendanceDayRow } from '../attendance/days/attendance-days-read.service';
import { SKIP_LIVE_PUBLISHER_CHECK, asSecondPerson } from '../../../test/support/second-person';
import { PayrollManualInputsService } from './manual-inputs.service';
import { PayrollInputsController } from './payroll-inputs.controller';
import { PayrollInputsPort } from './payroll-inputs.port';
import { buildPayrollWorld, type PayrollWorld } from './payroll-inputs.test-support';
import { LockedByDefaultRunStatus } from './payroll-run-status.port';
import { RegisterReopenListener } from './register-reopen.listener';
import { PayrollRegistersService } from './registers.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const clock = () => new Date('2026-12-16T06:00:00Z');
let w: PayrollWorld;
let app: INestApplication;
let baseUrl: string;
let locked: Awaited<ReturnType<typeof buildLocked>>;

function datesInclusive(from: string, to: string): string[] {
  const out: string[] = [];
  for (
    let t = Date.parse(`${from}T00:00:00Z`);
    t <= Date.parse(`${to}T00:00:00Z`);
    t += 86_400_000
  ) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

function day(employeeId: string, workDate: string): AttendanceDayRow {
  return {
    employeeId,
    workDate,
    dayKind: 'workday',
    status: 'present',
    workedMinutes: 480,
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeMinutes: 0,
    leaveRequestId: null,
    exceptionCodes: [],
  };
}

async function buildLocked(world: PayrollWorld) {
  const handoffId = randomUUID();
  await world.addCorrection({
    employeeId: world.employees.E1,
    workDate: '2026-11-10',
    kind: 'remote_work',
    number: 'ATC-1',
    status: 'approved',
    lockedPeriod: true,
    filedBy: world.users.UH,
  });
  const rows: AttendanceDayRow[] = [];
  for (const date of datesInclusive(world.P.periodStart, world.P.periodEnd)) {
    rows.push(day(world.employees.E1, date));
    rows.push(day(world.employees.E2, date));
  }
  rows.push({ ...day(world.employees.E1, '2026-11-10'), status: 'absent', workedMinutes: 0 });
  world.dayRows = rows;
  world.handoffs = [
    {
      id: handoffId,
      kind: 'advance_payroll_recovery',
      sourceType: 'travel_advance',
      sourceId: 'a1',
      sourceNumber: 'ADV-1',
      employeeId: world.employees.E1,
      employeeName: 'Employee One',
      direction: 'collect_from_employee',
      amountNpr: '5000.00',
      status: 'open',
      financeRefId: null,
      version: 1,
    },
  ];
  world.as('UH');
  const manual = await world.manualInputs.create({
    employeeId: world.employees.E1,
    periodId: world.P.id,
    kind: 'deduction',
    amountNpr: '250.00',
    reason: 'Uniform',
  });
  world.as('UF');
  await world.manualInputs.approve(manual.id, { expectedVersion: manual.version });
  world.as('UH');
  const built = await world.registers.build({ periodId: world.P.id });
  const blocker = built.exceptions.find((e) => e.code === 'no_join_date')!;
  const waived = await world.registers.waive(blocker.id, {
    expectedVersion: blocker.version,
    reason: 'Known',
  });
  world.as('UL');
  return await world.registers.lock(built.id, { expectedVersion: waived.version });
}

class RouteGrantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly world: PayrollWorld,
  ) {}
  canActivate(context: ExecutionContext): boolean {
    const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (action === undefined) throw refused('no_permission');
    const { principal } = this.world.caller.current();
    const decision = can(principal, action);
    if (!decision.allowed) throw refused(decision.reason);
    return true;
  }
}
const refused = (reason: DenyReason) =>
  new ForbiddenException({ code: 'forbidden', reason, message: 'Forbidden' });

beforeAll(async () => {
  w = await buildPayrollWorld();
  locked = await buildLocked(w);
  // A management member so the period-reopen workflow can route (finance is UF).
  await createStaffUser(w.ownerPool, {
    ...w.scope,
    idpOrgId: w.idpOrgId,
    roleKeys: ['management'],
  });
  w.as('UH');
  const fakeNotify = {
    notifyUser: async () => undefined,
    notifyRole: async () => undefined,
  };
  const approvals = new ApprovalsService(
    w.db,
    w.audit,
    fakeNotify as never,
    w.usersDirectory,
    w.caller as never,
    clock,
    new RoleCache(w.db),
  );
  const adminService = new ApprovalsAdminService(w.db, w.audit, w.caller as never, clock);
  const publisher = new ApprovalsAdminService(
    w.db,
    w.audit,
    asSecondPerson(w.caller) as never,
    clock,
  );
  await adminService.createWorkflow({
    key: PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE,
    name: 'Payroll period reopening',
    spec: PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC,
  });
  await publisher.publish(PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
  const realPeriods = new AttendancePeriodsService();
  approvals.registerSubject(new PeriodReopenSubject(realPeriods, w.audit));
  realPeriods.registerReopenListener(new RegisterReopenListener(new LockedByDefaultRunStatus()));
  const daysReadFake = { queuedCountBetween: async () => 0 };
  const realPeriodsAdmin = new AttendancePeriodsAdminService(
    w.db,
    w.caller as never,
    realPeriods,
    daysReadFake as never,
    approvals,
    w.audit,
    clock,
  );
  const registers = new PayrollRegistersService(
    w.db,
    w.caller as never,
    realPeriods,
    realPeriodsAdmin,
    w.builder,
    w.audit,
    w.notify,
    w.usersDirectory,
  );
  @Global()
  @Module({ providers: [{ provide: DB, useValue: w.db }], exports: [DB] })
  class TestDbModule {}
  @Module({
    controllers: [PayrollInputsController],
    providers: [
      { provide: PayrollManualInputsService, useValue: w.manualInputs },
      { provide: PayrollRegistersService, useValue: registers },
    ],
  })
  class TestPayrollModule {}
  const moduleRef = await Test.createTestingModule({
    imports: [TestDbModule, TestPayrollModule],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  app.useGlobalGuards(new RouteGrantGuard(app.get(Reflector), w));
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await w?.close();
});

const errorOf = (body: unknown) =>
  (body as { error?: { code?: string; reason?: string } }).error ?? {};

describe('payroll-inputs routes over HTTP', () => {
  it('A1 each route needs its permission', async () => {
    w.as('UX');
    const id = randomUUID();
    const key = randomUUID();
    const calls: {
      method: 'get' | 'post' | 'patch';
      path: string;
      body?: unknown;
      headers?: Record<string, string>;
    }[] = [
      { method: 'get', path: '/v1/payroll-inputs/manual' },
      {
        method: 'post',
        path: '/v1/payroll-inputs/manual',
        body: {
          employeeId: w.employees.E1,
          periodId: w.Q.id,
          kind: 'deduction',
          amountNpr: '10.00',
          reason: 'Tea',
        },
      },
      {
        method: 'patch',
        path: `/v1/payroll-inputs/manual/${id}`,
        body: { expectedVersion: 1, input: { reason: 'Tea' } },
      },
      {
        method: 'post',
        path: `/v1/payroll-inputs/manual/${id}/approve`,
        body: { expectedVersion: 1 },
      },
      {
        method: 'post',
        path: `/v1/payroll-inputs/manual/${id}/cancel`,
        body: { expectedVersion: 1 },
      },
      { method: 'get', path: '/v1/payroll-inputs/registers' },
      { method: 'post', path: '/v1/payroll-inputs/registers', body: { periodId: w.P.id } },
      { method: 'get', path: `/v1/payroll-inputs/registers/${locked.id}` },
      {
        method: 'post',
        path: `/v1/payroll-inputs/registers/${locked.id}/rebuild`,
        body: { expectedVersion: 1 },
      },
      {
        method: 'post',
        path: `/v1/payroll-inputs/exceptions/${id}/waive`,
        body: { expectedVersion: 1, reason: 'Known' },
      },
      {
        method: 'post',
        path: `/v1/payroll-inputs/registers/${locked.id}/lock`,
        body: { expectedVersion: 1 },
      },
      {
        method: 'post',
        path: `/v1/payroll-inputs/registers/${locked.id}/reopen-request`,
        body: { expectedVersion: locked.version, scope: 'register_only', reason: 'Wrong' },
        headers: { 'idempotency-key': key },
      },
    ];
    for (const call of calls) {
      let req = request(baseUrl)[call.method](call.path);
      if (call.headers !== undefined) req = req.set(call.headers);
      const res = call.body === undefined ? await req : await req.send(call.body as object);
      expect(res.status, `${call.method} ${call.path}`).toBe(403);
      expect(errorOf(res.body), `${call.method} ${call.path}`).toMatchObject({
        code: 'forbidden',
        reason: 'no_permission',
      });
    }
  });

  it('A2 list and detail shapes', async () => {
    w.as('UF');
    const list = await request(baseUrl).get('/v1/payroll-inputs/registers');
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.headers['x-total-count']).toBe('1');
    const items = PayrollRegisterDtoSchema.array().parse(list.body);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ consumed: false, lockedByName: w.names.UL });
    const detailRes = await request(baseUrl).get(`/v1/payroll-inputs/registers/${locked.id}`);
    expect(detailRes.status, JSON.stringify(detailRes.body)).toBe(200);
    const detail = PayrollRegisterDetailDtoSchema.parse(detailRes.body);
    expect(detail.id).toBe(locked.id);
    expect(detail.lines.length).toBeGreaterThan(0);
  });

  it('A3 reopen request goes through the period approval', async () => {
    w.as('UL');
    const key = randomUUID();
    const res = await request(baseUrl)
      .post(`/v1/payroll-inputs/registers/${locked.id}/reopen-request`)
      .set('idempotency-key', key)
      .send({ expectedVersion: locked.version, scope: 'register_only', reason: 'Wrong overtime' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    PayrollRegisterDetailDtoSchema.parse(res.body);
    const requests = await w.ownerPool.query<{
      id: string;
      document_type: string;
      document_id: string;
    }>(
      `SELECT id, document_type, document_id FROM app.approval_requests
        WHERE document_type = $1 AND document_id = $2`,
      [PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE, w.P.id],
    );
    expect(requests.rows).toHaveLength(1);

    w.as('UL', new Map([['payroll_input.lock', 'all']]));
    const forbidden = await request(baseUrl)
      .post(`/v1/payroll-inputs/registers/${locked.id}/reopen-request`)
      .set('idempotency-key', randomUUID())
      .send({
        expectedVersion: locked.version,
        scope: 'period_and_register',
        reason: 'Wrong overtime',
      });
    expect(forbidden.status, JSON.stringify(forbidden.body)).toBe(403);
    expect(errorOf(forbidden.body)).toMatchObject({ code: 'forbidden' });

    // Clear the open period request, consume the register, and ask again: the listener vetoes it.
    await withTx(w.ownerDb, w.scope, systemActor('test'), async (tx) => {
      await tx
        .update(attendancePeriods)
        .set({ reopenRequestId: null })
        .where(scoped(w.scope).where(attendancePeriods, eq(attendancePeriods.id, w.P.id)));
    });
    const port = new PayrollInputsPort(w.audit);
    w.as('UF');
    const actor = w.caller.current().actor;
    await withTx(w.db, w.scope, actor, async (tx) => {
      await port.markConsumed(tx, w.scope, locked.id, randomUUID());
    });
    const afterConsume = await w.registers.detail(locked.id);
    w.as('UL');
    const vetoed = await request(baseUrl)
      .post(`/v1/payroll-inputs/registers/${locked.id}/reopen-request`)
      .set('idempotency-key', randomUUID())
      .send({
        expectedVersion: afterConsume.version,
        scope: 'register_only',
        reason: 'Wrong overtime',
      });
    expect(vetoed.status, JSON.stringify(vetoed.body)).toBe(409);
    expect(errorOf(vetoed.body)).toMatchObject({ code: 'register_consumed' });
    void AuditService;
  });
});
