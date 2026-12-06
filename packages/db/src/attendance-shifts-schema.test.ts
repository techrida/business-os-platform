// 0400_shifts (P7 unit H19), with src/schema/attendance-shifts.ts. Run with:
//   pnpm --filter @bos/db exec vitest run src/attendance-shifts-schema.test.ts
//
// What must hold:
//   * D1 the Drizzle tables describe the SQL (columns, constraints, indexes by name) and the guard trigger exists;
//   * D2 checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * D3 shift rows keep their times, minutes and active names;
//   * D4 the guard refuses overlapping weekdays of one person or of two entity defaults.
// Writes run as bos_app in a transaction that sets the bos.* settings (like withTx); employees and the user are
// inserted as bos_owner first.
import { randomUUID } from 'node:crypto';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { SHIFT_STATUSES, shiftAssignments, shifts } from './schema/attendance-shifts.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TABLES: Record<string, PgTable> = { shifts, shift_assignments: shiftAssignments };

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

interface World {
  scope: Scope;
  userId: string;
  e1: string;
  e2: string;
}

/** Runs fn in one transaction on `pool`, with the actor and the acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:shifts-schema-test'],
      ['bos.correlation_id', `shifts-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function newWorld(): Promise<World> {
  const org = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, org);
  const scope = { tenantId: org.tenantId, organizationId: org.organizationId };
  const e1 = randomUUID();
  const e2 = randomUUID();
  await inTx(owner, scope, async (c) => {
    for (const [id, no] of [
      [e1, 'E-1'],
      [e2, 'E-2'],
    ] as const) {
      await c.query(
        `INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name)
         VALUES ($1, $2, $3, $4, $4)`,
        [id, scope.tenantId, scope.organizationId, no],
      );
    }
  });
  return { scope, userId, e1, e2 };
}

interface ShiftInsert {
  name?: string;
  start?: string;
  end?: string;
  crosses?: boolean;
  half?: number;
  full?: number;
  overtime?: number | null;
  status?: string;
}

async function insertShift(w: World, o: ShiftInsert = {}): Promise<string> {
  const id = randomUUID();
  await inTx(app, w.scope, (c) =>
    c.query(
      `INSERT INTO app.shifts (id, tenant_id, organization_id, name, start_time, end_time, crosses_midnight,
         full_day_minutes, half_day_minutes, overtime_after_minutes, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        o.name ?? `Shift ${id}`,
        o.start ?? '09:00',
        o.end ?? '17:00',
        o.crosses ?? false,
        o.full ?? 450,
        o.half ?? 225,
        o.overtime ?? null,
        o.status ?? 'active',
        w.userId,
      ],
    ),
  );
  return id;
}

async function insertAssignment(
  w: World,
  shiftId: string,
  o: { employeeId: string | null; weekdays: number[]; from: string; to?: string | null },
): Promise<string> {
  const id = randomUUID();
  await inTx(app, w.scope, (c) =>
    c.query(
      `INSERT INTO app.shift_assignments (id, tenant_id, organization_id, employee_id, shift_id, weekdays,
         effective_from, effective_to, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::smallint[], $7, $8, $9)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        o.employeeId,
        shiftId,
        o.weekdays,
        o.from,
        o.to ?? null,
        w.userId,
      ],
    ),
  );
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain pool queries (fixtures) get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:shifts-schema-test'],
    ['bos.correlation_id', 'shifts-schema-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  // Fixtures read outside a request: the no-RLS test role (X-T06 put RLS on users and organizations).
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('shifts and shift_assignments (0400)', () => {
  it('D1 the Drizzle tables describe the SQL of 0400', async () => {
    expect(SHIFT_STATUSES).toEqual(['active', 'retired']);
    for (const [name, table] of Object.entries(TABLES)) {
      const config = getTableConfig(table);
      expect(config.schema).toBe('app');
      const columns = await owner.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'app' AND table_name = $1`,
        [name],
      );
      expect(columns.rows.map((r) => r.column_name).sort(), name).toEqual(
        config.columns.map((c) => c.name).sort(),
      );
      const constraints = await owner.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c')`,
        [`app.${name}`],
      );
      expect(constraints.rows.map((r) => r.conname).sort(), name).toEqual(
        [
          ...config.foreignKeys.map((fk) => fk.getName()),
          ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
          ...config.checks.map((c) => c.name),
        ].sort(),
      );
      const indexes = await owner.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'app' AND tablename = $1 AND indexname <> $2
            AND indexname NOT IN (SELECT conname FROM pg_constraint WHERE conrelid = $3::regclass)`,
        [name, `${name}_pkey`, `app.${name}`],
      );
      expect(indexes.rows.map((r) => r.indexname).sort(), name).toEqual(
        config.indexes.map((i) => i.config.name ?? '(unnamed)').sort(),
      );
    }
    const triggers = await owner.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'app.shift_assignments'::regclass AND NOT tgisinternal`,
    );
    expect(triggers.rows.map((r) => r.tgname)).toContain('shift_assignments_guard');
  });

  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    expect(await checkAudit(owner)).toEqual([]);
    const rls = (await checkRls(owner)).filter((v) =>
      ['app.shifts', 'app.shift_assignments'].includes(v.table),
    );
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D3 shift rows keep their times, minutes and active names', async () => {
    const w = await newWorld();
    // crosses_midnight must equal (end_time <= start_time).
    await expect(insertShift(w, { crosses: true })).rejects.toMatchObject({
      code: '23514',
      constraint: 'shifts_times_check',
    });
    await expect(
      insertShift(w, { start: '22:00', end: '06:00', crosses: false }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'shifts_times_check',
    });
    await expect(insertShift(w, { half: 0 })).rejects.toMatchObject({
      code: '23514',
      constraint: 'shifts_minutes_check',
    });
    await expect(insertShift(w, { overtime: 100 })).rejects.toMatchObject({
      code: '23514',
      constraint: 'shifts_minutes_check',
    });
    // Active names are unique per entity, ignoring case and outer spaces; a retired name is free again.
    const first = await insertShift(w, { name: 'Day' });
    await expect(insertShift(w, { name: ' day ' })).rejects.toMatchObject({
      code: '23505',
      constraint: 'shifts_tenant_org_active_name_unique',
    });
    await inTx(app, w.scope, (c) =>
      c.query(`UPDATE app.shifts SET status = 'retired' WHERE id = $1`, [first]),
    );
    await expect(insertShift(w, { name: 'Day' })).resolves.toEqual(expect.any(String));
  });

  it('D4 the guard refuses overlapping weekdays of one person or of two defaults', async () => {
    const w = await newWorld();
    const s = await insertShift(w, { name: 'Guarded' });
    const overlap = { code: '23514', constraint: 'shift_assignments_no_overlap' };
    await insertAssignment(w, s, { employeeId: w.e1, weekdays: [1, 2, 3], from: '2026-12-01' });
    // Same person, shared weekday 3, dates overlap (the first row is open ended): refused.
    await expect(
      insertAssignment(w, s, { employeeId: w.e1, weekdays: [3, 4], from: '2027-01-01' }),
    ).rejects.toMatchObject(overlap);
    // Same person, other weekdays: fine. Another person, same weekdays: fine.
    const fourFive = await insertAssignment(w, s, {
      employeeId: w.e1,
      weekdays: [4, 5],
      from: '2026-12-01',
    });
    await insertAssignment(w, s, { employeeId: w.e2, weekdays: [1, 2, 3], from: '2026-12-01' });
    // Entity defaults (employee_id NULL) overlap each other.
    await insertAssignment(w, s, {
      employeeId: null,
      weekdays: [1],
      from: '2026-12-01',
      to: '2026-12-31',
    });
    await insertAssignment(w, s, { employeeId: null, weekdays: [1, 2], from: '2027-01-01' });
    await expect(
      insertAssignment(w, s, { employeeId: null, weekdays: [1, 2], from: '2026-12-31' }),
    ).rejects.toMatchObject(overlap);
    // An update is guarded too.
    await expect(
      inTx(app, w.scope, (c) =>
        c.query(`UPDATE app.shift_assignments SET weekdays = '{3,5}' WHERE id = $1`, [fourFive]),
      ),
    ).rejects.toMatchObject(overlap);
    await expect(
      insertAssignment(w, s, { employeeId: w.e2, weekdays: [8], from: '2030-01-01' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'shift_assignments_weekdays_check' });
    await expect(
      insertAssignment(w, s, {
        employeeId: w.e2,
        weekdays: [6],
        from: '2030-01-02',
        to: '2030-01-01',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'shift_assignments_dates_check' });
  });
});
