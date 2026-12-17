// 0765_stock_issues (P7 unit S30), with src/schema/supply-issues.ts.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { stockIssueLines, stockIssues, stockIssueSerials } from './schema/supply-issues.js';
import { createDepartment, createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0765_stock_issues.sql', import.meta.url),
  'utf8',
);
const DRIZZLE: Record<string, PgTable> = {
  stock_issues: stockIssues,
  stock_issue_lines: stockIssueLines,
  stock_issue_serials: stockIssueSerials,
};
const TABLES = Object.keys(DRIZZLE).map((name) => 'app.' + name);

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape: Shape = { columns: [], constraints: [], indexes: [] };
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" /.exec(line);
      if (constraint) shape.constraints.push(constraint[1] ?? '');
      else {
        const column = /^\s*"(\w+)" /.exec(line);
        if (column) shape.columns.push(column[1] ?? '');
      }
    }
    tables.set(block[1] ?? '', shape);
  }
  for (const match of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\);$/gm,
  )) {
    const indexes = tables.get(match[2] ?? '')?.indexes;
    if (indexes) indexes.push(match[1] ?? '');
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((column) => column.name),
    constraints: [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((unique) => unique.getName() ?? '(unnamed)'),
      ...config.checks.map((check) => check.name),
    ],
    indexes: config.indexes.map((index) => index.config.name ?? '(unnamed)'),
  };
}

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  constraints: [...shape.constraints].sort(),
  indexes: [...shape.indexes].sort(),
});

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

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
      ['bos.actor_id', 'system:supply-issues-test'],
      ['bos.correlation_id', 'supply-issues-test:' + randomUUID()],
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

async function fixture() {
  const entity = await createTenantWithEntity(app);
  const scope = { tenantId: entity.tenantId, organizationId: entity.organizationId };
  const { userId } = await createStaffUser(app, entity);
  const { departmentId } = await createDepartment(app, scope);
  const { warehouseId, locationId, itemId } = await inTx(app, scope, async (client) => {
    const unitId = (
      await client.query<{ id: string }>(
        'INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, $2) RETURNING id',
        [scope.tenantId, 'pc' + randomUUID().slice(0, 8)],
      )
    ).rows[0]!.id;
    const categoryId = (
      await client.query<{ id: string }>(
        'INSERT INTO app.catalog_categories (tenant_id, code, name) VALUES ($1, $2, $3) RETURNING id',
        [scope.tenantId, 'C' + randomUUID().slice(0, 8), 'Test category'],
      )
    ).rows[0]!.id;
    const itemId = (
      await client.query<{ id: string }>(
        'INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
        [
          scope.tenantId,
          'I' + randomUUID().slice(0, 8),
          'Test item',
          'stock',
          'none',
          unitId,
          categoryId,
        ],
      )
    ).rows[0]!.id;
    const warehouseId = (
      await client.query<{ id: string }>(
        'INSERT INTO app.warehouses (tenant_id, organization_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id',
        [scope.tenantId, scope.organizationId, 'W' + randomUUID().slice(0, 8), 'Test warehouse'],
      )
    ).rows[0]!.id;
    const locationId = (
      await client.query<{ id: string }>(
        'INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [scope.tenantId, scope.organizationId, warehouseId, 'MAIN', 'Main', 'storage'],
      )
    ).rows[0]!.id;
    return { warehouseId, locationId, itemId };
  });
  return { ...scope, userId, departmentId, warehouseId, locationId, itemId };
}

async function refusal(scope: Scope, query: (client: PoolClient) => Promise<unknown>) {
  try {
    await inTx(app, scope, query);
  } catch (error) {
    const value = error as { code?: string; constraint?: string };
    return { code: value.code, constraint: value.constraint };
  }
  return null;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
}, 180_000);

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('stock issues schema', () => {
  it('D1 the Drizzle tables describe the SQL and migrated database', async () => {
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(parsed.get(name)!));
    }
    const { rows } = await owner.query<{ table: string; column: string }>(
      'SELECT table_name AS table, column_name AS column FROM information_schema.columns WHERE table_schema = $1 AND table_name = ANY($2) ORDER BY table_name, ordinal_position',
      ['app', Object.keys(DRIZZLE)],
    );
    for (const name of Object.keys(DRIZZLE)) {
      expect(
        rows
          .filter((row) => row.table === name)
          .map((row) => row.column)
          .sort(),
        name,
      ).toEqual(parsed.get(name)!.columns.sort());
    }
    const expectedConstraints = Object.values(DRIZZLE).flatMap(
      (table) => drizzleShape(table).constraints,
    );
    const { rows: constraints } = await owner.query<{ name: string }>(
      'SELECT conname AS name FROM pg_constraint c JOIN pg_namespace n ON n.oid = (SELECT relnamespace FROM pg_class WHERE oid = c.conrelid) WHERE n.nspname = $1 AND conname = ANY($2)',
      ['app', expectedConstraints],
    );
    expect(constraints.map((row) => row.name).sort()).toEqual(expectedConstraints.sort());
    const expectedIndexes = Object.values(DRIZZLE).flatMap((table) => drizzleShape(table).indexes);
    const { rows: indexes } = await owner.query<{ name: string }>(
      'SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND indexname = ANY($2)',
      ['app', expectedIndexes],
    );
    expect(indexes.map((row) => row.name).sort()).toEqual(expectedIndexes.sort());
  });

  it('D2 tenancy, audit and row-level security checks find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = (await checkRls(owner)).filter((violation) => TABLES.includes(violation.table));
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D3 rejects invalid project, posting, reversal and line rows', async () => {
    const scope = await fixture();
    const insertIssue = () =>
      inTx(app, scope, async (client) => {
        const result = await client.query<{ id: string }>(
          'INSERT INTO app.stock_issues (tenant_id, organization_id, purpose, department_id, warehouse_id, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [
            scope.tenantId,
            scope.organizationId,
            'internal_use',
            scope.departmentId,
            scope.warehouseId,
            scope.userId,
          ],
        );
        return result.rows[0]!.id;
      });

    expect(
      await refusal(scope, (client) =>
        client.query(
          'INSERT INTO app.stock_issues (tenant_id, organization_id, purpose, department_id, warehouse_id, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
          [
            scope.tenantId,
            scope.organizationId,
            'project',
            scope.departmentId,
            scope.warehouseId,
            scope.userId,
          ],
        ),
      ),
    ).toEqual({ code: '23514', constraint: 'stock_issues_project_check' });

    expect(
      await refusal(scope, (client) =>
        client.query(
          'INSERT INTO app.stock_issues (tenant_id, organization_id, purpose, department_id, warehouse_id, status, occurred_on, posted_at, posted_by, created_by) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_DATE, now(), $7, $7)',
          [
            scope.tenantId,
            scope.organizationId,
            'internal_use',
            scope.departmentId,
            scope.warehouseId,
            'posted',
            scope.userId,
          ],
        ),
      ),
    ).toEqual({ code: '23514', constraint: 'stock_issues_number_status_check' });

    const originalId = await insertIssue();
    expect(
      await refusal(scope, (client) =>
        client.query(
          'INSERT INTO app.stock_issues (tenant_id, organization_id, purpose, department_id, warehouse_id, reverses_issue_id, reason, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [
            scope.tenantId,
            scope.organizationId,
            'internal_use',
            scope.departmentId,
            scope.warehouseId,
            originalId,
            '  ',
            scope.userId,
          ],
        ),
      ),
    ).toEqual({ code: '23514', constraint: 'stock_issues_reversal_reason_check' });

    const issueId = await insertIssue();
    expect(
      await refusal(scope, (client) =>
        client.query(
          'INSERT INTO app.stock_issue_lines (tenant_id, organization_id, stock_issue_id, line_no, item_id, location_id, quantity) VALUES ($1, $2, $3, 1, $4, $5, 0)',
          [scope.tenantId, scope.organizationId, issueId, scope.itemId, scope.locationId],
        ),
      ),
    ).toEqual({ code: '23514', constraint: 'stock_issue_lines_quantity_check' });
  });
});
