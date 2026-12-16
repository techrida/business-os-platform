// 0610_bank_statements (P7 unit F18), with src/schema/bank-statements.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/bank-statements-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, keys, checks, indexes), and all three are audited with
//     their tenant rule on;
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * a line is stored once per bank account and is money out or money in, never both;
//   * a line's description and reference, and a statement's preview rows, are redacted from the audit trail.
import { randomUUID } from 'node:crypto';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  bankImportProfiles,
  bankStatementLines,
  bankStatements,
} from './schema/bank-statements.js';
import {
  createCompanyBankAccount,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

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
  bank_import_profiles: bankImportProfiles,
  bank_statements: bankStatements,
  bank_statement_lines: bankStatementLines,
};

const EXPECTED_CONSTRAINTS: Record<string, string[]> = {
  bank_import_profiles: [
    'bank_import_profiles_tenant_id_tenants_id_fk',
    'bank_import_profiles_tenant_org_fk',
    'bank_import_profiles_tenant_org_id_unique',
    'bank_import_profiles_bank_account_fk',
    'bank_import_profiles_amount_style_check',
    'bank_import_profiles_version_check',
    'bank_import_profiles_tenant_org_account_unique',
    'bank_import_profiles_header_rows_check',
  ],
  bank_statements: [
    'bank_statements_tenant_id_tenants_id_fk',
    'bank_statements_tenant_org_fk',
    'bank_statements_tenant_org_id_unique',
    'bank_statements_bank_account_fk',
    'bank_statements_document_fk',
    'bank_statements_status_check',
    'bank_statements_created_by_user_fk',
    'bank_statements_imported_by_user_fk',
    'bank_statements_dates_check',
    'bank_statements_imported_check',
    'bank_statements_rows_check',
    'bank_statements_version_check',
  ],
  bank_statement_lines: [
    'bank_statement_lines_tenant_id_tenants_id_fk',
    'bank_statement_lines_tenant_org_fk',
    'bank_statement_lines_tenant_org_id_unique',
    'bank_statement_lines_statement_fk',
    'bank_statement_lines_bank_account_fk',
    'bank_statement_lines_match_state_check',
    'bank_statement_lines_tenant_org_account_hash_unique',
    'bank_statement_lines_tenant_org_statement_line_no_unique',
    'bank_statement_lines_amounts_check',
  ],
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

async function catalogShape(pool: Pool, table: string): Promise<Shape> {
  const qualified = `app.${table}`;
  const columns = await pool.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = $1`,
    [table],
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
      ['bos.actor_id', 'system:bank-statements-schema-test'],
      ['bos.correlation_id', `bank-statements-schema-test:${randomUUID()}`],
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

async function seed(): Promise<{
  scope: Scope;
  userId: string;
  bankAccountId: string;
  statementId: string;
}> {
  const scope = await createTenantWithEntity(app);
  const userId = (await createStaffUser(app, { ...scope })).userId;
  const bank = await createCompanyBankAccount(app, { ...scope, last4: 'F18A' });
  const documentId = randomUUID();
  await inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
       VALUES ($1, $2, $3, 'bank_statement', $4, $5)`,
      [documentId, scope.tenantId, scope.organizationId, bank.id, userId],
    ),
  );
  const statementId = randomUUID();
  await inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.bank_statements
         (id, tenant_id, organization_id, bank_account_id, from_date, to_date, document_id, file_name, rows, created_by)
       VALUES ($1, $2, $3, $4, '2026-11-01', '2026-11-05', $5, 'statement.csv',
               '[{"description":"SALARY RAM BAHADUR","debit":"85000.00"}]'::jsonb, $6)`,
      [statementId, scope.tenantId, scope.organizationId, bank.id, documentId, userId],
    ),
  );
  return { scope, userId, bankAccountId: bank.id, statementId };
}

async function insertLine(
  w: Awaited<ReturnType<typeof seed>>,
  values: {
    lineNo: number;
    dedupeHash: string;
    debit?: string;
    credit?: string;
    description?: string;
    reference?: string | null;
  },
): Promise<string> {
  const id = randomUUID();
  await inTx(app, w.scope, (c) =>
    c.query(
      `INSERT INTO app.bank_statement_lines
         (id, tenant_id, organization_id, statement_id, bank_account_id, line_no, txn_date,
          description, reference, debit, credit, dedupe_hash)
       VALUES ($1, $2, $3, $4, $5, $6, '2026-11-03', $7, $8, $9, $10, $11)`,
      [
        id,
        w.scope.tenantId,
        w.scope.organizationId,
        w.statementId,
        w.bankAccountId,
        values.lineNo,
        values.description ?? 'ATM withdrawal',
        values.reference === undefined ? null : values.reference,
        values.debit ?? '0.00',
        values.credit ?? '0.00',
        values.dedupeHash,
      ],
    ),
  );
  return id;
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

describe('bank statement tables', () => {
  it('S1 the three tables have their keys, checks, indexes, audit and tenant rule', async () => {
    for (const [table, definition] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(definition).schema, table).toBe('app');
      expect(sorted(drizzleShape(definition)), table).toEqual(
        sorted(await catalogShape(owner, table)),
      );
      const rows = await owner.query<{ name: string }>(
        `SELECT conname AS name FROM pg_catalog.pg_constraint
          WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c')`,
        [`app.${table}`],
      );
      expect(rows.rows.map((row) => row.name).sort(), table).toEqual(
        [...(EXPECTED_CONSTRAINTS[table] ?? [])].sort(),
      );
    }
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('S2 a line is stored once per account and is money out or in', async () => {
    const w = await seed();
    const auditRows = async (entityType: string, entityId: string) => {
      const { rows } = await owner.query<{
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      }>(
        `SELECT before, after FROM audit.audit_events
          WHERE tenant_id = $1 AND entity_type = $2 AND entity_id = $3`,
        [w.scope.tenantId, entityType, entityId],
      );
      return rows;
    };

    const statementEvents = await auditRows('bank_statements', w.statementId);
    expect(statementEvents).toHaveLength(1);
    expect(statementEvents[0]?.after).not.toBeNull();
    expect(statementEvents[0]?.after).not.toHaveProperty('rows');

    const first = await insertLine(w, {
      lineNo: 1,
      dedupeHash: 'a'.repeat(64),
      description: 'SALARY RAM BAHADUR',
      reference: 'REF-SECRET',
      debit: '85000.00',
    });
    const lineEvents = await auditRows('bank_statement_lines', first);
    expect(lineEvents).toHaveLength(1);
    expect(lineEvents[0]?.after).not.toBeNull();
    expect(lineEvents[0]?.after).not.toHaveProperty('description');
    expect(lineEvents[0]?.after).not.toHaveProperty('reference');

    await expect(
      insertLine(w, { lineNo: 2, dedupeHash: 'a'.repeat(64), debit: '1.00' }),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'bank_statement_lines_tenant_org_account_hash_unique',
    });

    await expect(
      insertLine(w, {
        lineNo: 3,
        dedupeHash: 'b'.repeat(64),
        debit: '10.00',
        credit: '5.00',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bank_statement_lines_amounts_check' });
  });
});
