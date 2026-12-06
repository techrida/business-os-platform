// Integration test of shifts on a real Postgres (P7 unit H19, tests W1 to W4): a night shift saved with the midnight
// flag and answered in HH:mm, the active-name rule per entity, merged edits with the version, and the retire rule.
// Real: migrations, bos_app queries, the service. Faked: the caller (no HTTP request) and the clock.
// Run: pnpm --filter @bos/api exec vitest run src/modules/attendance/shifts/shifts.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ShiftDtoSchema, type CreateShiftBody } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { ShiftAssignmentsService } from './shift-assignments.service';
import { ShiftsService } from './shifts.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA1: TxScope;
let scopeA2: TxScope;
let userId = '';
let e1 = '';
let e2 = '';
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

async function insertEmployee(scope: TxScope, no: string): Promise<string> {
  const id = randomUUID();
  await withTx(db, scope, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name, status)
          VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${no}, ${`Person ${no}`}, 'active')`,
    ),
  );
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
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
  e1 = await insertEmployee(scopeA1, 'W-1');
  e2 = await insertEmployee(scopeA1, 'W-2');
  shifts = new ShiftsService(db, caller as never, clock);
  // The assignments service is only used here to give a shift an open assignment; employees are read through it.
  assignments = new ShiftAssignmentsService(
    db,
    caller as never,
    shifts,
    { getEmployeeRef: async () => ({}) } as never,
    clock,
  );
});

beforeEach(() => {
  current.scope = scopeA1;
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

const unique = (name: string) => `${name} ${randomUUID().slice(0, 6)}`;

describe('shifts', () => {
  it('W1 a night shift is saved with the midnight flag and answered in HH:mm', async () => {
    const created = await shifts.create({
      ...day(unique('Night')),
      startTime: '22:00',
      endTime: '06:00',
      fullDayMinutes: 420,
      halfDayMinutes: 210,
    });
    expect(() => ShiftDtoSchema.parse(created)).not.toThrow();
    expect(created).toMatchObject({
      crossesMidnight: true,
      startTime: '22:00',
      endTime: '06:00',
      status: 'active',
      createdBy: userId,
      version: 1,
    });
    expect((await shifts.list()).map((s) => s.id)).toContain(created.id);
  });

  it('W2 an active name is taken once per entity; a retired name is free again; another entity may use it', async () => {
    const name = unique('Twice');
    const first = await shifts.create(day(name));
    await expect(shifts.create(day(name))).rejects.toMatchObject({
      response: { code: 'shift_name_taken' },
    });
    await expect(shifts.create(day(` ${name.toUpperCase()} `))).rejects.toMatchObject({
      response: { code: 'shift_name_taken' },
    });
    await shifts.update(first.id, { expectedVersion: 1, shift: { status: 'retired' } });
    await expect(shifts.create(day(name))).resolves.toMatchObject({ name });
    current.scope = scopeA2;
    await expect(shifts.create(day(name))).resolves.toMatchObject({ name });
  });

  it('W3 edits check the merged shift and the version', async () => {
    const created = await shifts.create(day(unique('Edit')));
    await expect(
      shifts.update(created.id, { expectedVersion: 1, shift: { endTime: '09:00' } }),
    ).rejects.toMatchObject({
      response: { message: 'A shift cannot start and end at the same time.' },
    });
    const updated = await shifts.update(created.id, {
      expectedVersion: 1,
      shift: { endTime: '18:00', fullDayMinutes: 450 },
    });
    expect(updated).toMatchObject({ version: 2, endTime: '18:00' });
    await expect(
      shifts.update(created.id, { expectedVersion: 1, shift: { endTime: '18:00' } }),
    ).rejects.toMatchObject({
      response: {
        message: 'This record was changed by someone else; reload it and try again',
      },
    });
  });

  it('W4 a shift in use cannot be retired; one used only in the past can', async () => {
    const inUse = await shifts.create(day(unique('InUse')));
    const past = await shifts.create(day(unique('Past')));
    await assignments.create({
      employeeId: e1,
      shiftId: inUse.id,
      weekdays: [1],
      effectiveFrom: '2026-12-01',
    });
    await assignments.create({
      employeeId: e2,
      shiftId: past.id,
      weekdays: [1],
      effectiveFrom: '2026-11-01',
      effectiveTo: '2026-11-30',
    });
    await expect(
      shifts.update(inUse.id, { expectedVersion: 1, shift: { status: 'retired' } }),
    ).rejects.toMatchObject({
      response: {
        code: 'conflict',
        message: 'End or move the assignments that use this shift before retiring it.',
      },
    });
    await expect(
      shifts.update(past.id, { expectedVersion: 1, shift: { status: 'retired' } }),
    ).resolves.toMatchObject({ status: 'retired' });
    current.scope = scopeA2;
    await expect(
      shifts.update(inUse.id, { expectedVersion: 1, shift: { name: 'x' } }),
    ).rejects.toMatchObject({ response: { code: 'not_found' } });
  });
});
