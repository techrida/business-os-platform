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
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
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

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let appNoRls: Pool;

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
