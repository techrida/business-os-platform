// Integration test of shift assignments on a real Postgres (P7 unit H19, tests A1 to A7): the person and the shift
// name on the row, overlaps, refused shifts and employees, the shift-on-a-date resolver, the recalculation requests
// and the other-entity wall. Real: migrations, bos_app queries, the services, AuditService. Faked: the caller and
// the clock.
// Run: pnpm --filter @bos/api exec vitest run src/modules/attendance/shifts/shift-assignments.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ShiftAssignmentDtoSchema, type CreateShiftBody } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../employees/structure/structure-read.service';
import { ShiftAssignmentsService } from './shift-assignments.service';
import { ShiftsService } from './shifts.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scopeA1: TxScope;
let scopeA2: TxScope;
let userId = '';
let e1 = '';
let e2 = '';
let e3 = '';
let e4 = '';
const current: { scope: TxScope } = { scope: { tenantId: '', organizationId: '' } };

const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: userId, correlationId: 'test-corr' },
    principal: {
      userId,
      zitadelUserId: 'z-user-1',
      ...current.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map([['attendance.config.manage', 'all']]),
    } satisfies Principal,
  }),
};

// 12:45 in Kathmandu on Monday 2026-12-07.
const clock = () => new Date('2026-12-07T06:00:00Z');
let shifts: ShiftsService;
let assignments: ShiftAssignmentsService;

const day = (name: string): CreateShiftBody => ({
  name,
  startTime: '09:00',
  endTime: '17:00',
  breakMinutes: 30,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  overtimeAfterMinutes: null,
});
const unique = (name: string) => `${name} ${randomUUID().slice(0, 6)}`;

async function insertEmployee(
  scope: TxScope,
  no: string,
  status: 'active' | 'exited' = 'active',
): Promise<string> {
  const id = randomUUID();
  await withTx(db, scope, systemActor('test'), (tx) =>
    tx.execute(
      status === 'exited'
        ? sql`INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name, status, exit_date, exit_reason)
              VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${no}, ${`Person ${no}`}, 'exited', '2026-01-31', 'resigned')`
        : sql`INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name, status)
              VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${no}, ${`Person ${no}`}, 'active')`,
    ),
  );
  return id;
}

/** The queue rows of an employee as `workDate:reason`, oldest day first. */
async function queued(employeeId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ work_date: string; reason: string }>(
    `SELECT to_char(work_date, 'YYYY-MM-DD') AS work_date, reason FROM ops.attendance_recalc_queue
      WHERE employee_id = $1 ORDER BY work_date`,
    [employeeId],
  );
  return rows.map((r) => `${r.work_date}:${r.reason}`);
}

async function emptyQueue(): Promise<void> {
  await ownerPool.query(`DELETE FROM ops.attendance_recalc_queue WHERE tenant_id = $1`, [
    scopeA1.tenantId,
  ]);
}

const refused = (code: string) => ({ response: { code } });

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scopeA1 = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const otherEntityId = randomUUID();
  await withTx(db, scopeA1, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${otherEntityId}, ${scopeA1.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                  ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
    ),
  );
  scopeA2 = { tenantId: scopeA1.tenantId, organizationId: otherEntityId };
  userId = (await createStaffUser(appPool, { ...scopeA1, idpOrgId: tenant.idpOrgId })).userId;
  e4 = await insertEmployee(scopeA2, 'A-4');

  const audit = new AuditService(db);
  shifts = new ShiftsService(db, caller as never, clock);
  assignments = new ShiftAssignmentsService(
    db,
    caller as never,
    shifts,
    new EmployeesService(
      db,
      caller as never,
      audit,
      new StructureReadService(db, caller as never, new ReportingLineService()),
    ),
    clock,
  );
});

beforeEach(async () => {
  current.scope = scopeA1;
  // Fresh people per test, so one test's assignments never overlap another's.
  e1 = await insertEmployee(scopeA1, 'A-1-' + randomUUID().slice(0, 6));
  e2 = await insertEmployee(scopeA1, 'A-2-' + randomUUID().slice(0, 6));
  e3 = await insertEmployee(scopeA1, 'A-3-' + randomUUID().slice(0, 6), 'exited');
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('shift assignments', () => {
  it("A1 a person's assignment carries the shift name and the employee", async () => {
    const s = await shifts.create(day('Day A1'));
    const created = await assignments.create({
      employeeId: e1,
      shiftId: s.id,
      weekdays: [5, 1, 1],
      effectiveFrom: '2026-12-08',
    });
    expect(() => ShiftAssignmentDtoSchema.parse(created)).not.toThrow();
    expect(created).toMatchObject({ weekdays: [1, 5], shiftName: 'Day A1' });
    expect(created.employee).toMatchObject({ id: e1 });
    expect((await assignments.list({})).map((a) => a.id)).toContain(created.id);
    expect(await assignments.list({ employeeId: e2 })).toEqual([]);
  });

  it('A2 an overlap answers 409 assignment_overlap; other weekdays or people are fine', async () => {
    const s = await shifts.create(day(unique('A2')));
    await assignments.create({
      employeeId: e1,
      shiftId: s.id,
      weekdays: [1],
      effectiveFrom: '2027-03-15',
    });
    await expect(
      assignments.create({
        employeeId: e1,
        shiftId: s.id,
        weekdays: [1],
        effectiveFrom: '2027-03-15',
      }),
    ).rejects.toMatchObject(refused('assignment_overlap'));
    const tuesday = await assignments.create({
      employeeId: e1,
      shiftId: s.id,
      weekdays: [2],
      effectiveFrom: '2027-03-15',
    });
    await assignments.create({
      employeeId: e2,
      shiftId: s.id,
      weekdays: [1, 5],
      effectiveFrom: '2027-03-15',
    });
    await expect(
      assignments.update(tuesday.id, {
        expectedVersion: 1,
        assignment: { weekdays: [1, 2] },
      }),
    ).rejects.toMatchObject(refused('assignment_overlap'));
  });

  it("A3 a retired shift, an unknown employee and another entity's employee are refused", async () => {
    const retiredShift = await shifts.create(day(unique('A3')));
    await shifts.update(retiredShift.id, { expectedVersion: 1, shift: { status: 'retired' } });
    const live = await shifts.create(day(unique('A3 live')));
    const base = { shiftId: live.id, weekdays: [1], effectiveFrom: '2027-06-07' };
    await expect(
      assignments.create({ ...base, shiftId: retiredShift.id, employeeId: e1 }),
    ).rejects.toMatchObject({
      response: { code: 'conflict', message: 'This shift is retired; choose an active shift.' },
    });
    await expect(assignments.create({ ...base, employeeId: randomUUID() })).rejects.toMatchObject(
      refused('not_found'),
    );
    await expect(assignments.create({ ...base, employeeId: e4 })).rejects.toMatchObject(
      refused('not_found'),
    );
    await expect(
      assignments.create({ ...base, employeeId: e1, effectiveTo: '2027-06-06' }),
    ).rejects.toMatchObject(refused('bad_request'));
  });

  it("A4 shiftOn reads the person's own shift, else the entity default, else nothing", async () => {
    const d = await shifts.create({
      ...day(unique('Default')),
      startTime: '08:00',
      endTime: '16:00',
    });
    const n = await shifts.create({ ...day(unique('Own')), startTime: '10:00', endTime: '18:00' });
    await assignments.create({
      employeeId: null,
      shiftId: d.id,
      weekdays: [7, 1, 2, 3, 4, 5],
      effectiveFrom: '2026-12-01',
    });
    await assignments.create({
      employeeId: e1,
      shiftId: n.id,
      weekdays: [1],
      effectiveFrom: '2026-12-01',
      effectiveTo: '2026-12-31',
    });
    const at = async (employeeId: string, date: string) =>
      withTx(
        db,
        scopeA1,
        systemActor('test'),
        async (tx) => await shifts.shiftOn(tx, scopeA1, employeeId, date),
        READ_ONLY,
      );
    expect((await at(e1, '2026-12-07'))?.shiftId).toBe(n.id);
    expect(await at(e1, '2026-12-07')).toMatchObject({ startTime: '10:00', endTime: '18:00' });
    expect((await at(e1, '2026-12-08'))?.shiftId).toBe(d.id);
    expect((await at(e1, '2027-01-04'))?.shiftId).toBe(d.id);
    expect(await at(e2, '2026-12-05')).toBeNull();
  });

  it('A5 a new assignment queues its past days, up to today, for recalculation', async () => {
    const s = await shifts.create(day(unique('A5')));
    await emptyQueue();
    await assignments.create({
      employeeId: e1,
      shiftId: s.id,
      weekdays: [1, 2],
      effectiveFrom: '2026-12-01',
      effectiveTo: '2026-12-07',
    });
    expect(await queued(e1)).toEqual(
      ['01', '02', '03', '04', '05', '06', '07'].map((d) => `2026-12-${d}:shift`),
    );
    await assignments.create({
      employeeId: e2,
      shiftId: s.id,
      weekdays: [1],
      effectiveFrom: '2027-01-01',
    });
    expect(await queued(e2)).toEqual([]);
    await emptyQueue();
    await ownerPool.query(
      `INSERT INTO ops.attendance_recalc_queue (tenant_id, organization_id, employee_id, work_date, reason)
       VALUES ($1, $2, $3, '2026-12-05', 'manual')`,
      [scopeA1.tenantId, scopeA1.organizationId, e1],
    );
    await assignments.create({
      employeeId: null,
      shiftId: s.id,
      weekdays: [6],
      effectiveFrom: '2026-12-05',
      effectiveTo: '2026-12-05',
    });
    expect(await queued(e1)).toEqual(['2026-12-05:manual']);
    expect(await queued(e2)).toEqual(['2026-12-05:shift']);
    expect(await queued(e3)).toEqual([]);
  });

  it("A6 editing an assignment or a shift's times queues the old and new days", async () => {
    const s = await shifts.create(day(unique('A6')));
    const row = await assignments.create({
      employeeId: e2,
      shiftId: s.id,
      weekdays: [1],
      effectiveFrom: '2026-12-05',
      effectiveTo: '2026-12-07',
    });
    await emptyQueue();
    await assignments.update(row.id, {
      expectedVersion: 1,
      assignment: { effectiveFrom: '2026-12-04' },
    });
    expect(await queued(e2)).toEqual(['04', '05', '06', '07'].map((d) => `2026-12-${d}:shift`));
    await emptyQueue();
    await shifts.update(s.id, { expectedVersion: 1, shift: { graceInMinutes: 15 } });
    expect(await queued(e2)).toEqual(['04', '05', '06', '07'].map((d) => `2026-12-${d}:shift`));
    await emptyQueue();
    await shifts.update(s.id, { expectedVersion: 2, shift: { name: unique('Renamed') } });
    expect(await queued(e2)).toEqual([]);
  });

  it('A7 another entity sees none of it', async () => {
    const s = await shifts.create(day(unique('A7')));
    const row = await assignments.create({
      employeeId: e1,
      shiftId: s.id,
      weekdays: [3],
      effectiveFrom: '2028-01-05',
    });
    current.scope = scopeA2;
    expect(await shifts.list()).toEqual([]);
    expect(await assignments.list({})).toEqual([]);
    await expect(
      assignments.update(row.id, { expectedVersion: 1, assignment: { weekdays: [3, 4] } }),
    ).rejects.toMatchObject(refused('not_found'));
  });
});
