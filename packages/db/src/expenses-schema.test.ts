// 0395_expense_claims (P7 unit H14), with src/schema/expenses.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/expenses-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraint names, index names) of the five tables;
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * claim amounts and lines keep their CHECK and unique rules;
//   * deleting a line deletes its receipt rows, never the document.
// Setup mirrors people-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set per
// transaction.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  expenseCategories,
  expenseClaimLines,
  expenseClaimReceipts,
  expenseClaims,
  expensePolicyLimits,
} from './schema/expenses.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0395_expense_claims.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  'app.expense_categories': expenseCategories,
  'app.expense_policy_limits': expensePolicyLimits,
  'app.expense_claims': expenseClaims,
  'app.expense_claim_lines': expenseClaimLines,
  'app.expense_claim_receipts': expenseClaimReceipts,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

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

/** The live table: columns, its foreign key, unique and check constraints, and the indexes no constraint owns. */
async function catalogShape(pool: Pool, qualified: string): Promise<Shape> {
  const [schema, table] = qualified.split('.');
  const columns = await pool.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2`,
    [schema, table],
  );
  const constraints = await pool.query<{ name: string }>(
    `SELECT conname AS name FROM pg_catalog.pg_constraint
      WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c')`,
    [qualified],
  );
  const indexes = await pool.query<{ name: string }>(
    `SELECT i.relname AS name
       FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
      WHERE x.indrelid = $1::regclass
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conindid = x.indexrelid)`,
    [qualified],
  );
  return {
    columns: columns.rows.map((r) => r.name),
    constraints: constraints.rows.map((r) => r.name),
    indexes: indexes.rows.map((r) => r.name),
  };
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(
  pool: Pool,
  scope: Pick<Scope, 'tenantId' | 'organizationId'>,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:expenses-schema-test'],
      ['bos.correlation_id', `expenses-schema-test:${randomUUID()}`],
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

/** Inserts one row as bos_app and returns its id. Column names are SQL names. */
async function insertRow(
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
): Promise<string> {
  const row = { tenant_id: scope.tenantId, organization_id: scope.organizationId, ...values };
  const columns = Object.keys(row);
  const { rows } = await inTx(app, scope, (c) =>
    c.query<{ id: string }>(
      `INSERT INTO ${table} (${columns.map((k) => `"${k}"`).join(', ')})
       VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    ),
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no row inserted into ${table}`);
  return id;
}

interface Seed {
  scope: Scope;
  userId: string;
  employeeId: string;
  accountId: string;
  costCenterId: string;
}

/** One entity with a user, an employee, an expense account and a cost centre. */
async function seed(): Promise<Seed> {
  const scope = await createTenantWithEntity(app);
  const userId = (await createStaffUser(app, scope)).userId;
  const tag = randomUUID().slice(0, 8);
  const employeeId = await insertRow(scope, 'app.employees', {
    employee_no: `E-${tag}`,
    legal_name: 'Rich Moneyworth',
    user_id: userId,
  });
  const accountId = await insertRow(scope, 'app.expense_accounts', {
    code: `X-${tag}`,
    name: 'Travel expenses',
  });
  const costCenterId = await insertRow(scope, 'app.cost_centers', {
    code: `CC-${tag}`,
    name: 'General',
  });
  return { scope, userId, employeeId, accountId, costCenterId };
}

const category = (s: Seed, values: Record<string, unknown> = {}) =>
  insertRow(s.scope, 'app.expense_categories', {
    name: `Travel ${randomUUID().slice(0, 6)}`,
    expense_account_id: s.accountId,
    created_by: s.userId,
    ...values,
  });

const claim = (s: Seed, values: Record<string, unknown> = {}) =>
  insertRow(s.scope, 'app.expense_claims', {
    number: `EXP-${randomUUID().slice(0, 8)}`,
    employee_id: s.employeeId,
    purpose: 'Client visit',
    cost_center_id: s.costCenterId,
    filed_by: s.userId,
    ...values,
  });

const line = (s: Seed, claimId: string, categoryId: string, values: Record<string, unknown> = {}) =>
  insertRow(s.scope, 'app.expense_claim_lines', {
    claim_id: claimId,
    line_no: 1,
    expense_date: '2026-12-07',
    category_id: categoryId,
    payment_method: 'cash',
    amount: '100.00',
    fx_rate: '1.000000',
    fx_rate_date: '2026-12-07',
    fx_rate_source: 'NPR',
    amount_npr: '100.00',
    ...values,
  });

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

describe('0395 and src/schema/expenses.ts', () => {
  it('D1 the Drizzle tables describe the SQL of 0395', async () => {
    const created = [...SQL_TEXT.matchAll(/CREATE TABLE "app"\."(\w+)"/g)].map(
      (m) => `app.${m[1] ?? ''}`,
    );
    expect(created.sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [qualified, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, qualified).toBe('app');
      const catalog = await catalogShape(owner, qualified);
      if (qualified === 'app.expense_claims') {
        // H16 adds this constraint in SQL; its explicit migration test covers it because Drizzle stays H14-shaped.
        catalog.constraints = catalog.constraints.filter(
          (name) => name !== 'expense_claims_advance_fk',
        );
      }
      expect(sorted(drizzleShape(table)), qualified).toEqual(sorted(catalog));
    }
  });
});

describe('expense tables on a migrated database', () => {
  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });
});

describe('expense claim rules', () => {
  it('D3 claim amounts and lines keep their rules', async () => {
    const s = await seed();
    await expect(
      claim(s, { total_npr: '100.00', reimbursable_npr: '200.00' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'expense_claims_amounts_check' });
    await expect(
      claim(s, { total_npr: '100.00', reimbursable_npr: '100.00', payable_npr: '50.00' }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'expense_claims_amounts_check' });

    const categoryId = await category(s);
    const claimId = await claim(s);
    await expect(line(s, claimId, categoryId, { currency: 'EUR' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'expense_claim_lines_currency_check',
    });
    await expect(
      line(s, claimId, categoryId, { payment_method: 'company_paid', reimbursable: true }),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'expense_claim_lines_company_paid_check',
    });
    await expect(line(s, claimId, categoryId, { tax_amount: '150.00' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'expense_claim_lines_amount_check',
    });
    await line(s, claimId, categoryId);
    await expect(line(s, claimId, categoryId)).rejects.toMatchObject({
      code: '23505',
      constraint: 'expense_claim_lines_tenant_org_claim_line_no_unique',
    });

    await category(s, { name: ' travel ' });
    await expect(category(s, { name: 'Travel' })).rejects.toMatchObject({
      code: '23505',
      constraint: 'expense_categories_tenant_org_active_name_unique',
    });
  });
});

describe('expense receipts', () => {
  it('D4 deleting a line deletes its receipts', async () => {
    const s = await seed();
    const claimId = await claim(s);
    const lineId = await line(s, claimId, await category(s));
    const documentId = await insertRow(s.scope, 'app.documents', {
      owner_type: 'expense_claim',
      owner_id: claimId,
    });
    const receiptId = await insertRow(s.scope, 'app.expense_claim_receipts', {
      line_id: lineId,
      document_id: documentId,
    });

    await inTx(app, s.scope, (c) =>
      c.query('DELETE FROM app.expense_claim_lines WHERE id = $1', [lineId]),
    );

    const receipts = await owner.query('SELECT 1 FROM app.expense_claim_receipts WHERE id = $1', [
      receiptId,
    ]);
    expect(receipts.rowCount).toBe(0);
    const docs = await owner.query('SELECT 1 FROM app.documents WHERE id = $1', [documentId]);
    expect(docs.rowCount).toBe(1);
  });
});
