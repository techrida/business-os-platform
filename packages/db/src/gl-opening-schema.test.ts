import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { openingItemImports } from './schema/gl-opening.js';
import { createParty, createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0640_opening_item_imports.sql', import.meta.url),
  'utf8',
);

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

function sqlShape(text: string, name: string): Shape {
  const block = [...text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)].find(
    (match) => match[1] === name,
  )?.[2];
  if (block === undefined) return { columns: [], constraints: [], indexes: [] };
  const columns: string[] = [];
  const constraints: string[] = [];
  for (const line of block.split('\n')) {
    const constraint = /^\s*CONSTRAINT "(\w+)" /.exec(line);
    const column = /^\s*"(\w+)" /.exec(line);
    if (constraint) constraints.push(constraint[1] ?? '');
    else if (column) columns.push(column[1] ?? '');
  }
  const indexes = [
    ...text.matchAll(/CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);/g),
  ]
    .filter((match) => match[2] === name)
    .map(
      (match) => `${match[1] ?? ''} (${(match[3] ?? '').replaceAll('"', '').replaceAll(',', ',')})`,
    );
  return { columns, constraints, indexes };
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((column) => column.name),
    constraints: [
      ...config.foreignKeys.map((foreignKey) => foreignKey.getName()),
      ...config.uniqueConstraints.map((unique) => unique.getName() ?? '(unnamed)'),
      ...config.checks.map((check) => check.name),
    ],
    indexes: config.indexes.map(
      (index) =>
        `${index.config.name ?? '(unnamed)'} (${index.config.columns.map((column) => ('name' in column ? column.name : '(sql)')).join(',')})`,
    ),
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
  idpOrgId: string;
  userId: string;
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
      ['bos.actor_id', 'system:gl-opening-schema-test'],
      ['bos.correlation_id', `gl-opening-schema-test:${randomUUID()}`],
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
  const entity = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, {
    tenantId: entity.tenantId,
    organizationId: entity.organizationId,
    idpOrgId: entity.idpOrgId,
  });
  return { ...entity, userId };
}

async function insertJournal(
  scope: Scope,
  options: { id?: string; status?: string; reversesManualJournalId?: string | null } = {},
): Promise<string> {
  const id = options.id ?? randomUUID();
  await inTx(owner, scope, async (client) => {
    await client.query(
      `INSERT INTO app.manual_journals
         (id, tenant_id, organization_id, kind, accounting_date, memo, status, prepared_by, reverses_manual_journal_id)
       VALUES ($1, $2, $3, 'opening', DATE '2026-07-16', 'Opening balances', $4, $5, $6)`,
      [
        id,
        scope.tenantId,
        scope.organizationId,
        options.status ?? 'draft',
        scope.userId,
        options.reversesManualJournalId ?? null,
      ],
    );
  });
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:gl-opening-schema-test'],
    ['bos.correlation_id', 'gl-opening-schema-test'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0640 opening item imports and the opening-journal index', () => {
  it('opening_item_imports has its keys, checks, audit and tenant rule', async () => {
    const parsed = sqlShape(SQL_TEXT, 'opening_item_imports');
    expect(getTableConfig(openingItemImports).schema).toBe('app');
    expect(sorted(drizzleShape(openingItemImports))).toEqual(sorted(parsed));
    expect(parsed.constraints).toEqual(
      expect.arrayContaining([
        'opening_item_imports_tenant_id_tenants_id_fk',
        'opening_item_imports_tenant_org_fk',
        'opening_item_imports_tenant_org_id_unique',
        'opening_item_imports_status_check',
        'opening_item_imports_created_by_user_fk',
        'opening_item_imports_committed_by_user_fk',
        'opening_item_imports_file_name_check',
        'opening_item_imports_counts_check',
        'opening_item_imports_rows_check',
        'opening_item_imports_committed_check',
      ]),
    );
    expect(SQL_TEXT).toContain("SELECT audit.attach('app.opening_item_imports')");
    expect(SQL_TEXT).toContain("SELECT app.enable_tenant_rls('app.opening_item_imports')");
    expect(SQL_TEXT).toContain('opening_item_imports_tenant_org_created_idx');
    expect(SQL_TEXT).toContain('manual_journals_tenant_org_opening_unique');

    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);

    const scope = await newScope();
    await expect(
      inTx(owner, scope, (client) =>
        client.query(
          `INSERT INTO app.opening_item_imports
             (tenant_id, organization_id, status, file_name, row_count, valid_count, error_count, rows, created_by)
           VALUES ($1, $2, 'committed', 'opening.csv', 0, 0, 0, '[]'::jsonb, $3)`,
          [scope.tenantId, scope.organizationId, scope.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'opening_item_imports_committed_check' });
    await expect(
      inTx(owner, scope, (client) =>
        client.query(
          `INSERT INTO app.opening_item_imports
             (tenant_id, organization_id, file_name, row_count, valid_count, error_count, rows, created_by)
           VALUES ($1, $2, 'opening.csv', 1, 0, 0, '[]'::jsonb, $3)`,
          [scope.tenantId, scope.organizationId, scope.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'opening_item_imports_counts_check' });
  });

  it('a second live opening journal is refused', async () => {
    const scope = await newScope();
    const first = await insertJournal(scope);
    await expect(insertJournal(scope)).rejects.toMatchObject({
      code: '23505',
      constraint: 'manual_journals_tenant_org_opening_unique',
    });

    await inTx(owner, scope, (client) =>
      client.query(`UPDATE app.manual_journals SET status = 'discarded' WHERE id = $1`, [first]),
    );
    const replacement = await insertJournal(scope);
    await expect(
      insertJournal(scope, { reversesManualJournalId: replacement }),
    ).resolves.toBeDefined();
  });

  it('open items accept the opening source types on the right side only', async () => {
    const scope = await newScope();
    const customer = await createParty(app, { tenantId: scope.tenantId, kind: 'customer' });
    const vendor = await createParty(app, { tenantId: scope.tenantId, kind: 'vendor' });
    const insert = (side: string, sourceType: string, partyId: string) =>
      inTx(app, scope, (client) =>
        client.query(
          `INSERT INTO app.open_items
             (tenant_id, organization_id, side, direction, customer_party_id, vendor_party_id,
              source_type, source_id, currency, amount, amount_npr, fx_rate, document_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'NPR', 10, 10, 1, '2026-06-01')`,
          [
            scope.tenantId,
            scope.organizationId,
            side,
            side === 'receivable' ? 'debit' : 'credit',
            side === 'receivable' ? partyId : null,
            side === 'payable' ? partyId : null,
            sourceType,
            randomUUID(),
          ],
        ),
      );

    await expect(
      insert('receivable', 'opening_receivable', customer.partyId),
    ).resolves.toBeDefined();
    await expect(insert('payable', 'opening_receivable', vendor.partyId)).rejects.toMatchObject({
      constraint: 'open_items_source_side_check',
    });
    await expect(insert('payable', 'opening_payable', vendor.partyId)).resolves.toBeDefined();
  });
});
