import { randomUUID } from 'node:crypto';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';
import { expensePaymentHandoffs } from './schema/expenses-handoffs.js';

interface Scope {
  tenantId: string;
  organizationId: string;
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
      ['bos.actor_id', 'system:expense-handoffs-test'],
      ['bos.correlation_id', `expense-handoffs-test:${randomUUID()}`],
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

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId } = await createTenantWithEntity(app);
  return { tenantId, organizationId };
}

async function newEmployee(scope: Scope): Promise<string> {
  const employeeId = randomUUID();
  await inTx(app, scope, (client) =>
    client.query(
      `INSERT INTO app.employees (id, tenant_id, organization_id, employee_no, legal_name, status)
       VALUES ($1, $2, $3, $4, 'Handoffs Test Employee', 'active')`,
      [employeeId, scope.tenantId, scope.organizationId, `E-${employeeId.slice(0, 8)}`],
    ),
  );
  return employeeId;
}

interface InsertHandoff {
  scope: Scope;
  employeeId: string;
  sourceId?: string;
  kind?: string;
  sourceType?: string;
  direction?: string;
  amountNpr?: string;
  status?: string;
  doneAt?: Date | null;
}

async function insertHandoff(input: InsertHandoff): Promise<string> {
  const sourceId = input.sourceId ?? randomUUID();
  await inTx(app, input.scope, (client) =>
    client.query(
      `INSERT INTO app.expense_payment_handoffs
         (tenant_id, organization_id, kind, source_type, source_id, employee_id, direction, amount_npr, status, done_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        input.scope.tenantId,
        input.scope.organizationId,
        input.kind ?? 'expense_reimbursement',
        input.sourceType ?? 'expense_claim',
        sourceId,
        input.employeeId,
        input.direction ?? 'pay_employee',
        input.amountNpr ?? '1500.00',
        input.status ?? 'open',
        input.doneAt ?? null,
      ],
    ),
  );
  return sourceId;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('expense payment handoffs schema', () => {
  it('D1 the Drizzle table and migration 0440 use the same names', async () => {
    const config = getTableConfig(expensePaymentHandoffs);
    const expectedColumns = [
      'id',
      'tenant_id',
      'organization_id',
      'kind',
      'source_type',
      'source_id',
      'employee_id',
      'direction',
      'amount_npr',
      'status',
      'finance_ref_id',
      'finance_reference',
      'picked_at',
      'done_at',
      'cancelled_at',
      'reopen_count',
      'reopen_reason',
      'version',
      'created_at',
      'updated_at',
    ];
    const expectedConstraints = [
      'expense_payment_handoffs_tenant_id_unique',
      'expense_payment_handoffs_tenant_org_id_unique',
      'expense_payment_handoffs_tenant_id_tenants_id_fk',
      'expense_payment_handoffs_tenant_org_fk',
      'expense_payment_handoffs_employee_fk',
      'expense_payment_handoffs_kind_check',
      'expense_payment_handoffs_source_type_check',
      'expense_payment_handoffs_direction_check',
      'expense_payment_handoffs_status_check',
      'expense_payment_handoffs_amount_check',
      'expense_payment_handoffs_done_check',
      'expense_payment_handoffs_reopen_count_check',
      'expense_payment_handoffs_version_check',
    ];
    const expectedIndexes = [
      'expense_payment_handoffs_live_source_unique',
      'expense_payment_handoffs_tenant_org_status_idx',
      'expense_payment_handoffs_tenant_org_employee_idx',
    ];
    expect(config.columns.map((column) => column.name).sort()).toEqual(expectedColumns.sort());
    const drizzleConstraints = [
      ...config.foreignKeys.map((foreignKey) => foreignKey.getName()),
      ...config.uniqueConstraints.map((unique) => unique.name ?? ''),
      ...config.checks.map((check) => check.name),
    ].sort();
    expect(drizzleConstraints).toEqual(expectedConstraints.sort());
    expect(config.indexes.map((index) => index.config.name).sort()).toEqual(expectedIndexes.sort());

    const columns = await owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'app' AND table_name = 'expense_payment_handoffs'`,
    );
    expect(columns.rows.map((row) => row.column_name).sort()).toEqual(expectedColumns.sort());
    const constraints = await owner.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE conrelid = 'app.expense_payment_handoffs'::regclass AND contype <> 'p'`,
    );
    expect(constraints.rows.map((row) => row.conname).sort()).toEqual(expectedConstraints.sort());
    const indexes = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = 'app' AND tablename = 'expense_payment_handoffs'`,
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual(
      expect.arrayContaining(expectedIndexes),
    );
    expect(
      indexes.rows.find((row) => row.indexname === 'expense_payment_handoffs_live_source_unique')
        ?.indexdef,
    ).toMatch(/\bWHERE\b/);
  });

  it('D2 one live handoff per source; the rules hold', async () => {
    const scope = await newScope();
    const employeeId = await newEmployee(scope);
    const sourceId = randomUUID();
    await insertHandoff({ scope, employeeId, sourceId });
    await expect(insertHandoff({ scope, employeeId, sourceId })).rejects.toMatchObject({
      code: '23505',
      constraint: 'expense_payment_handoffs_live_source_unique',
    });
    await inTx(app, scope, (client) =>
      client.query(
        `UPDATE app.expense_payment_handoffs SET status = 'cancelled', cancelled_at = now()
         WHERE source_id = $1`,
        [sourceId],
      ),
    );
    await expect(insertHandoff({ scope, employeeId, sourceId })).resolves.toBe(sourceId);

    await expect(
      insertHandoff({
        scope,
        employeeId,
        kind: 'advance_disbursement',
        sourceType: 'expense_claim',
      }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'expense_payment_handoffs_source_type_check',
    });
    await expect(
      insertHandoff({ scope, employeeId, direction: 'collect_from_employee' }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'expense_payment_handoffs_direction_check',
    });
    await expect(insertHandoff({ scope, employeeId, amountNpr: '0.00' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'expense_payment_handoffs_amount_check',
    });
    await expect(insertHandoff({ scope, employeeId, status: 'done' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'expense_payment_handoffs_done_check',
    });
  });
});
