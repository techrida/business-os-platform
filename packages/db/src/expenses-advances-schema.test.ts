import { randomUUID } from 'node:crypto';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { advanceLedgerEntries, travelAdvances } from './schema/expenses-advances.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

interface Scope {
  tenantId: string;
  organizationId: string;
}

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

const DRIZZLE: Record<string, PgTable> = {
  'app.travel_advances': travelAdvances,
  'app.advance_ledger_entries': advanceLedgerEntries,
};

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  constraints: [...shape.constraints].sort(),
  indexes: [...shape.indexes].sort(),
});

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((column) => column.name),
    constraints: [
      ...config.foreignKeys.map((foreignKey) => foreignKey.getName()),
      ...config.uniqueConstraints.map((unique) => unique.name ?? '(unnamed)'),
      ...config.checks.map((check) => check.name),
    ],
    indexes: config.indexes.map((index) => index.config.name ?? '(unnamed)'),
  };
}

async function catalogShape(pool: Pool, qualified: string): Promise<Shape> {
  const columns = await pool.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = $1`,
    [qualified.split('.')[1]],
  );
  const constraints = await pool.query<{ name: string }>(
    `SELECT conname AS name FROM pg_catalog.pg_constraint
      WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c')`,
    [qualified],
  );
  const indexes = await pool.query<{ name: string }>(
    `SELECT i.relname AS name FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
      WHERE x.indrelid = $1::regclass
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conindid = x.indexrelid)`,
    [qualified],
  );
  return {
    columns: columns.rows.map((row) => row.name),
    constraints: constraints.rows.map((row) => row.name),
    indexes: indexes.rows.map((row) => row.name),
  };
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

async function inTx<T>(
  pool: Pool,
  scope: Scope,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:advance-schema-test'],
      ['bos.correlation_id', `advance-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function seed(): Promise<{ scope: Scope; advanceId: string }> {
  const scope = await createTenantWithEntity(app);
  const userId = (await createStaffUser(app, scope)).userId;
  const tag = randomUUID().slice(0, 8);
  const employeeId = randomUUID();
  await inTx(app, scope, (client) =>
    client.query(
      `INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name, status)
       VALUES ($1, $2, $3, $4, 'Advance Schema Employee', 'active')`,
      [employeeId, scope.tenantId, scope.organizationId, `E-${tag}`],
    ),
  );
  const costCenterId = randomUUID();
  await inTx(app, scope, (client) =>
    client.query(
      `INSERT INTO app.cost_centers (id, tenant_id, organization_id, code, name)
       VALUES ($1, $2, $3, $4, 'General')`,
      [costCenterId, scope.tenantId, scope.organizationId, `CC-${tag}`],
    ),
  );
  const advanceId = randomUUID();
  await inTx(app, scope, (client) =>
    client.query(
      `INSERT INTO app.travel_advances
         (id, tenant_id, organization_id, number, employee_id, purpose, destination, trip_start,
          trip_end, currency, amount, fx_rate, fx_rate_date, fx_rate_source, amount_npr,
          cost_center_id, filed_by)
       VALUES ($1, $2, $3, $4, $5, 'Field visit', 'Pokhara', '2026-12-20', '2026-12-22',
               'NPR', '100.00', '1.000000', '2026-12-20', 'NPR', '100.00', $6, $7)`,
      [
        advanceId,
        scope.tenantId,
        scope.organizationId,
        `ADV-${tag}`,
        employeeId,
        costCenterId,
        userId,
      ],
    ),
  );
  return { scope, advanceId };
}

async function insertEntry(
  scope: Scope,
  advanceId: string,
  input: { entryKind: string; amountNpr: string; sourceId?: string },
): Promise<string> {
  const sourceId = input.sourceId ?? randomUUID();
  await inTx(app, scope, (client) =>
    client.query(
      `INSERT INTO app.advance_ledger_entries
         (tenant_id, organization_id, advance_id, entry_kind, amount_npr, source_type, source_id, entry_date)
       VALUES ($1, $2, $3, $4, $5, 'manual', $6, '2026-12-20')`,
      [scope.tenantId, scope.organizationId, advanceId, input.entryKind, input.amountNpr, sourceId],
    ),
  );
  return sourceId;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0450 and travel advance schema', () => {
  it('D1 the Drizzle tables describe the SQL of 0450', async () => {
    for (const [qualified, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, qualified).toBe('app');
      expect(sorted(drizzleShape(table)), qualified).toEqual(
        sorted(await catalogShape(owner, qualified)),
      );
    }
    const claimFk = await owner.query<{ name: string }>(
      `SELECT conname AS name FROM pg_constraint WHERE conname = 'expense_claims_advance_fk'`,
    );
    expect(claimFk.rows.map((row) => row.name)).toEqual(['expense_claims_advance_fk']);
  });

  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D3 the ledger is append-only, signed and unique per source', async () => {
    const { scope, advanceId } = await seed();
    const sourceId = await insertEntry(scope, advanceId, {
      entryKind: 'disbursed',
      amountNpr: '100.00',
    });
    const entry = await owner.query<{ id: string }>(
      `SELECT id FROM app.advance_ledger_entries WHERE source_id = $1`,
      [sourceId],
    );
    const entryId = entry.rows[0]?.id;
    if (!entryId) throw new Error('ledger entry was not inserted');

    await expect(
      insertEntry(scope, advanceId, { entryKind: 'disbursed', amountNpr: '-1.00' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'advance_ledger_entries_sign_check' });
    await expect(
      insertEntry(scope, advanceId, { entryKind: 'claim_applied', amountNpr: '5.00' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'advance_ledger_entries_sign_check' });
    await insertEntry(scope, advanceId, {
      entryKind: 'claim_applied',
      amountNpr: '-5.00',
      sourceId,
    });
    await expect(
      insertEntry(scope, advanceId, {
        entryKind: 'claim_applied',
        amountNpr: '-5.00',
        sourceId,
      }),
    ).rejects.toMatchObject({ code: '23505', constraint: 'advance_ledger_entries_source_unique' });
    await expect(
      inTx(app, scope, (client) =>
        client.query(`UPDATE app.advance_ledger_entries SET note = 'changed' WHERE id = $1`, [
          entryId,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'advance_ledger_entries_append_only' });
    await expect(
      inTx(app, scope, (client) =>
        client.query(`DELETE FROM app.advance_ledger_entries WHERE id = $1`, [entryId]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'advance_ledger_entries_append_only' });
  });
});
