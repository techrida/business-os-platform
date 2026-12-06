// 0390_leave_setup (P7 unit H11) with src/schema/leave.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/leave-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the migrated tables (columns, constraints and indexes by name), and the two EXCLUDE
//     constraints and the ledger's append-only trigger exist (SQL only);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * the balance ledger refuses updates, deletes, wrong signs and a second row of one source;
//   * rules and years never overlap; keys, year dates and the closed marker are checked.
// Setup mirrors work-calendar-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set per
// transaction; fixtures write through the no-RLS test role (X-T06).
import { randomUUID } from 'node:crypto';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  leaveAccrualRuns,
  leaveBalanceEntries,
  leaveTypePolicies,
  leaveTypes,
  leaveYears,
} from './schema/leave.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const DRIZZLE: Record<string, PgTable> = {
  leave_types: leaveTypes,
  leave_type_policies: leaveTypePolicies,
  leave_years: leaveYears,
  leave_balance_entries: leaveBalanceEntries,
  leave_accrual_runs: leaveAccrualRuns,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

interface Scope {
  tenantId: string;
  organizationId: string;
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let appNoRls: Pool;

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:leave-schema-test'],
      ['bos.correlation_id', `leave-schema-test:${randomUUID()}`],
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

/** A tenant with its default entity, one staff user and one leave type `annual`. */
async function newEntity(): Promise<Scope & { userId: string; typeId: string }> {
  const entity = await createTenantWithEntity(appNoRls);
  const scope = { tenantId: entity.tenantId, organizationId: entity.organizationId };
  const { userId } = await createStaffUser(appNoRls, { ...scope, idpOrgId: entity.idpOrgId });
  const typeId = await inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.leave_types (tenant_id, organization_id, key, name) VALUES ($1, $2, 'annual', 'Annual leave')
       RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    return rows[0]?.id ?? '';
  });
  return { ...scope, userId, typeId };
}

/** Inserts one leave year of `scope` and returns its id. */
async function insertYear(
  scope: Scope,
  label: string,
  start: string,
  end: string,
  extra: { status?: string } = {},
): Promise<string> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.leave_years (tenant_id, organization_id, label, start_date, end_date, basis, status)
       VALUES ($1, $2, $3, $4::date, $5::date, 'fiscal_year', $6) RETURNING id`,
      [scope.tenantId, scope.organizationId, label, start, end, extra.status ?? 'open'],
    );
    return rows[0]?.id ?? '';
  });
}

async function liveShape(table: string): Promise<Shape> {
  const columns = await owner.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = $1`,
    [table],
  );
  const constraints = await owner.query<{ name: string; type: string }>(
    `SELECT conname AS name, contype AS type FROM pg_constraint WHERE conrelid = ('app.' || $1)::regclass`,
    [table],
  );
  const indexes = await owner.query<{ name: string }>(
    `SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'app' AND tablename = $1`,
    [table],
  );
  const constraintNames = new Set(constraints.rows.map((r) => r.name));
  return {
    columns: columns.rows.map((r) => r.name),
    constraints: constraints.rows
      .filter((r) => ['f', 'u', 'c'].includes(r.type))
      .map((r) => r.name),
    // Indexes that back a constraint (the primary key, the unique keys, the EXCLUDE) are compared as constraints.
    indexes: indexes.rows.map((r) => r.name).filter((name) => !constraintNames.has(name)),
  };
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
      ...config.checks.map((c) => c.name),
    ],
    indexes: config.indexes.map((i) => i.config.name ?? '(unnamed)'),
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:leave-schema-test'],
    ['bos.correlation_id', 'leave-schema-test-0001'],
  ]) {
    for (const role of ['bos_app', 'bos_app_bypass']) {
      await bosAdmin.query(`ALTER ROLE ${role} IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    }
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
  appNoRls = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await appNoRls?.end();
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('D1 the Drizzle tables describe the SQL of 0390', () => {
  it.each(Object.keys(DRIZZLE))('%s: same columns, constraints and indexes', async (name) => {
    const table = DRIZZLE[name];
    if (table === undefined) throw new Error(`no Drizzle table for ${name}`);
    expect(getTableConfig(table).schema).toBe('app');
    expect(sorted(drizzleShape(table))).toEqual(sorted(await liveShape(name)));
  });

  it('keeps the two EXCLUDE constraints and the append-only trigger (SQL only)', async () => {
    const excludes = await owner.query<{ name: string; type: string }>(
      `SELECT conname AS name, contype AS type FROM pg_constraint
        WHERE conname IN ('leave_type_policies_no_overlap', 'leave_years_no_overlap') ORDER BY conname`,
    );
    expect(excludes.rows).toEqual([
      { name: 'leave_type_policies_no_overlap', type: 'x' },
      { name: 'leave_years_no_overlap', type: 'x' },
    ]);
    const triggers = await owner.query<{ name: string }>(
      `SELECT tgname AS name FROM pg_trigger
        WHERE tgrelid = 'app.leave_balance_entries'::regclass AND tgname = 'leave_balance_entries_append_only'`,
    );
    expect(triggers.rows).toEqual([{ name: 'leave_balance_entries_append_only' }]);
  });
});

describe('D2 checkTenancy, checkAudit and checkRls find nothing', () => {
  it('finds no violation on the migrated schema', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
    // The checkers pass on a schema without the tables too: prove they are there and covered.
    const { rows } = await owner.query<{ table: string; rls: boolean }>(
      `SELECT relname AS table, relrowsecurity AS rls FROM pg_class
        WHERE relnamespace = 'app'::regnamespace AND relname = ANY($1::text[]) ORDER BY relname`,
      [Object.keys(DRIZZLE)],
    );
    expect(rows).toEqual(
      Object.keys(DRIZZLE)
        .sort()
        .map((table) => ({ table, rls: true })),
    );
  });
});

describe('D3 the ledger refuses updates, deletes and wrong signs', () => {
  it('keeps the ledger append-only, signed and one row per source', async () => {
    const s = await newEntity();
    const yearId = await insertYear(s, '2083/84', '2026-07-17', '2027-07-16');
    const employeeId = await inTx(app, s, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name)
         VALUES ($1, $2, 'EMP-1', 'Leah Vday') RETURNING id`,
        [s.tenantId, s.organizationId],
      );
      return rows[0]?.id ?? '';
    });
    const sourceId = randomUUID();
    const insertEntry = (kind: string, days: string, source: string) =>
      inTx(app, s, async (c) => {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO app.leave_balance_entries
             (tenant_id, organization_id, employee_id, leave_type_id, leave_year_id, entry_kind, days, effective_date,
              source_type, source_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, DATE '2026-11-16', 'leave_accrual_run', $8) RETURNING id`,
          [s.tenantId, s.organizationId, employeeId, s.typeId, yearId, kind, days, source],
        );
        return rows[0]?.id ?? '';
      });
    const entryId = await insertEntry('accrual', '1.50', sourceId);

    const appendOnly = { code: '23514', constraint: 'leave_balance_entries_append_only' };
    await expect(
      inTx(app, s, (c) =>
        c.query('UPDATE app.leave_balance_entries SET days = 2 WHERE id = $1', [entryId]),
      ),
    ).rejects.toMatchObject(appendOnly);
    await expect(
      inTx(app, s, (c) =>
        c.query('DELETE FROM app.leave_balance_entries WHERE id = $1', [entryId]),
      ),
    ).rejects.toMatchObject(appendOnly);

    const sign = { code: '23514', constraint: 'leave_balance_entries_sign_check' };
    await expect(insertEntry('accrual', '-1', randomUUID())).rejects.toMatchObject(sign);
    await expect(insertEntry('taken', '1', randomUUID())).rejects.toMatchObject(sign);
    await expect(insertEntry('opening', '0', randomUUID())).rejects.toMatchObject(sign);

    await expect(insertEntry('accrual', '1.50', sourceId)).rejects.toMatchObject({
      code: '23505',
      constraint: 'leave_balance_entries_source_unique',
    });
  });
});

describe('D4 rules and years cannot overlap; dates and keys are checked', () => {
  it('refuses overlapping rules and years, a bad key, an empty year and a closed year with no close time', async () => {
    const s = await newEntity();
    const insertRule = (from: string) =>
      inTx(app, s, (c) =>
        c.query(
          `INSERT INTO app.leave_type_policies (tenant_id, organization_id, leave_type_id, effective_from, created_by)
           VALUES ($1, $2, $3, $4::date, $5)`,
          [s.tenantId, s.organizationId, s.typeId, from, s.userId],
        ),
      );
    await insertRule('2026-01-01');
    await expect(insertRule('2026-06-01')).rejects.toMatchObject({
      code: '23P01',
      constraint: 'leave_type_policies_no_overlap',
    });

    await insertYear(s, '2082/83', '2025-07-17', '2026-07-16');
    await expect(insertYear(s, '2083/84', '2026-07-16', '2027-07-16')).rejects.toMatchObject({
      code: '23P01',
      constraint: 'leave_years_no_overlap',
    });

    await expect(
      inTx(app, s, (c) =>
        c.query(
          `INSERT INTO app.leave_types (tenant_id, organization_id, key, name) VALUES ($1, $2, 'Annual', 'Annual')`,
          [s.tenantId, s.organizationId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'leave_types_key_check' });
    await expect(insertYear(s, 'empty', '2030-01-01', '2030-01-01')).rejects.toMatchObject({
      code: '23514',
      constraint: 'leave_years_dates_check',
    });
    await expect(
      insertYear(s, 'closed', '2031-01-01', '2031-12-31', { status: 'closed' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'leave_years_closed_check' });
  });
});
