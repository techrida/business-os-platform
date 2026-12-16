// 0535_gl_config_changes and 0537_vendor_bill_line_account_fk (P7 unit F04), with src/schema/gl-config.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/gl-config-schema.test.ts
//
// What must hold:
//   * the Drizzle table describes the SQL (columns, constraints, index by name);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * an applied change has applied_at and no other change has it;
//   * a bill line's account (0537) may be empty, and otherwise is an expense account of the line's entity.
// Setup mirrors catalogue-schema.test.ts: migrate as bos_owner, write as bos_app with the tenant set.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { glConfigChanges } from './schema/gl-config.js';
import {
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0535_gl_config_changes.sql', import.meta.url),
  'utf8',
);

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');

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
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    const parts = (m[3] ?? '').split(/,(?![^(]*\))/);
    tables.get(m[2] ?? '')?.indexes.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
  }
  return tables;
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
    indexes: config.indexes.map(
      (i) =>
        `${i.config.name ?? '(unnamed)'} (${i.config.columns
          .map((c) => ('name' in c ? c.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and the tenant set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:gl-config-schema-test'],
      ['bos.correlation_id', `gl-config-schema-test:${randomUUID()}`],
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

/** A draft vendor bill of the scope's entity with everything its lines need; `line` adds one line. */
async function seedBill(pool: Pool, scope: Scope & { idpOrgId: string }) {
  const { userId } = await createStaffUser(pool, scope);
  const { partyId } = await createParty(pool, { tenantId: scope.tenantId, kind: 'vendor' });
  const ids = await inTx(pool, scope, async (c) => {
    const pan = randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
    await c.query(
      `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
       VALUES ($1, $2, 'Himal Supplies Pvt. Ltd.', 'company', $3, 'NP', $4)`,
      [partyId, scope.tenantId, pan, userId],
    );
    await c.query(
      `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
       VALUES ($1, $2, $3, 'NPR')`,
      [scope.tenantId, scope.organizationId, partyId],
    );
    const tax = await c.query<{ id: string }>(
      `INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
       VALUES ($1, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2024-01-01') RETURNING id`,
      [scope.tenantId],
    );
    const document = await c.query<{ id: string }>(
      `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
       VALUES ($1, $2, 'test_memo', $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, randomUUID()],
    );
    const bill = await c.query<{ id: string }>(
      `INSERT INTO app.vendor_bills
         (tenant_id, organization_id, kind, vendor_id, vendor_invoice_no, invoice_date, fiscal_year, currency,
          document_id, status, net_total, vat_total, tds_total, payable_total, fx_rate, payable_total_npr, entered_by)
       VALUES ($1, $2, 'bill', $3, $4, '2026-11-06', '2083/84', 'NPR', $5, 'draft', 100.00, 13.00, 0, 113.00, 1,
         113.00, $6)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        partyId,
        `INV-${randomUUID()}`,
        document.rows[0]!.id,
        userId,
      ],
    );
    return { taxCodeId: tax.rows[0]!.id, billId: bill.rows[0]!.id };
  });
  let lineNo = 0;
  const line = (accountId: string | null, stockMatched = false) =>
    inTx(pool, scope, async (c) => {
      lineNo += 1;
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO app.vendor_bill_lines
           (tenant_id, organization_id, vendor_bill_id, line_no, description, account_id, stock_matched,
            quantity, unit_price, net_amount, tax_code_id, vat_amount)
         VALUES ($1, $2, $3, $4, 'Consulting', $5, $6, 1, 100.00, 100.00, $7, 13.00) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          ids.billId,
          lineNo,
          accountId,
          stockMatched,
          ids.taxCodeId,
        ],
      );
      return rows[0]!.id;
    });
  return { ...ids, line };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const role of ['bos_app', 'bos_app_bypass']) {
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:gl-config-schema-test'],
      ['bos.correlation_id', 'gl-config-schema-test-0001'],
    ]) {
      await bosAdmin.query(`ALTER ROLE ${role} IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    }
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

describe('0535 and src/schema/gl-config.ts', () => {
  it('gl_config_changes has its keys, checks, index, audit and tenant rule', async () => {
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()]).toEqual(['gl_config_changes']);
    expect(getTableConfig(glConfigChanges).schema).toBe('app');
    const sqlShape = parsed.get('gl_config_changes') ?? {
      columns: [],
      constraints: [],
      indexes: [],
    };
    expect(sorted(drizzleShape(glConfigChanges))).toEqual(sorted(sqlShape));
    expect(sqlShape.constraints.sort()).toEqual(
      [
        'gl_config_changes_tenant_id_tenants_id_fk',
        'gl_config_changes_tenant_org_fk',
        'gl_config_changes_tenant_org_id_unique',
        'gl_config_changes_kind_check',
        'gl_config_changes_status_check',
        'gl_config_changes_approval_request_fk',
        'gl_config_changes_requested_by_user_fk',
        'gl_config_changes_version_check',
        'gl_config_changes_payload_check',
        'gl_config_changes_applied_check',
      ].sort(),
    );
    expect(sqlShape.indexes).toEqual([
      'gl_config_changes_tenant_org_status_idx (tenant_id,organization_id,status)',
    ]);
    expect(SQL_TEXT).toContain("SELECT audit.attach('app.gl_config_changes');");
    expect(SQL_TEXT).toContain("SELECT app.enable_tenant_rls('app.gl_config_changes');");

    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = (await checkRls(owner)).filter((v) => v.table === 'app.gl_config_changes');
    expect(rls, describeRlsViolations(rls)).toEqual([]);

    const scope = await createTenantWithEntity(app);
    const { userId } = await createStaffUser(app, scope);
    const insert = (status: string, appliedAt: string | null) =>
      inTx(app, scope, (c) =>
        c.query(
          `INSERT INTO app.gl_config_changes
             (tenant_id, organization_id, kind, payload, summary, status, requested_by, applied_at)
           VALUES ($1, $2, 'template_load', '{"kind":"template_load"}', 'Load the default chart of accounts',
             $3, $4, $5)`,
          [scope.tenantId, scope.organizationId, status, userId, appliedAt],
        ),
      );
    await expect(insert('applied', null)).rejects.toMatchObject({
      code: '23514',
      constraint: 'gl_config_changes_applied_check',
    });
    await expect(insert('pending_approval', new Date().toISOString())).rejects.toMatchObject({
      code: '23514',
      constraint: 'gl_config_changes_applied_check',
    });
    await expect(insert('pending_approval', null)).resolves.toBeDefined();
    await expect(insert('applied', new Date().toISOString())).resolves.toBeDefined();
  });

  it('vendor_bill_lines.account_id is optional only on a stock line and must name an expense account of the entity', async () => {
    const scope = await createTenantWithEntity(app);
    const bill = await seedBill(app, scope);
    const own = await createExpenseAccount(app, scope);
    await expect(bill.line(null)).rejects.toMatchObject({
      code: '23514',
      constraint: 'vendor_bill_lines_stock_account_check',
    });
    await expect(bill.line(null, true)).resolves.toBeDefined();
    await expect(bill.line(own.id)).resolves.toBeDefined();
    await expect(bill.line(randomUUID())).rejects.toMatchObject({
      code: '23503',
      constraint: 'vendor_bill_lines_account_fk',
    });
    const other = await createTenantWithEntity(app);
    const foreign = await createExpenseAccount(app, other);
    await expect(bill.line(foreign.id)).rejects.toMatchObject({
      code: '23503',
      constraint: 'vendor_bill_lines_account_fk',
    });
  });
});
