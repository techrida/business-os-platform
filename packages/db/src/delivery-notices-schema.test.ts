// 0710_vendor_delivery_notices (P7 unit S08), with src/schema/supply-delivery-notices.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/delivery-notices-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraints, indexes by name);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * a notice needs a vendor, a received notice carries its receipt, and the PO must be the vendor's own.
// Setup mirrors posting-contract-schema.test.ts: migrate as bos_owner, write as bos_app with the tenant and entity set.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { DatabaseError, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  vendorDeliveryNoticeDocuments,
  vendorDeliveryNoticeLines,
  vendorDeliveryNotices,
} from './schema/supply-delivery-notices.js';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0710_vendor_delivery_notices.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  vendor_delivery_notices: vendorDeliveryNotices,
  vendor_delivery_notice_documents: vendorDeliveryNoticeDocuments,
  vendor_delivery_notice_lines: vendorDeliveryNoticeLines,
};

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
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    const columns = (m[3] ?? '')
      .split(',')
      .map((c) => c.replaceAll('"', '').trim())
      .join(',');
    tables.get(m[2] ?? '')?.indexes.push(`${m[1] ?? ''} (${columns})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      // The SQL declares the primary key inline on "id", so it has no CONSTRAINT line to compare.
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

describe('0710_vendor_delivery_notices and src/schema/supply-delivery-notices.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('the Drizzle tables describe the SQL', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'\)/g)].map(
      (m) => m[1],
    );
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
    const ruled = [...SQL_TEXT.matchAll(/SELECT app\.enable_tenant_rls\('app\.(\w+)'\);/g)].map(
      (m) => m[1],
    );
    expect(ruled.sort()).toEqual(Object.keys(DRIZZLE).sort());
  });
});

// ---------------------------------------------------------------------------------------------
// Against a migrated database
// ---------------------------------------------------------------------------------------------

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  userId: string;
}

/** Runs fn in one transaction as bos_app, with the actor, tenant and acting entity set (like withTx). */
async function inTx<T>(scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:delivery-notices-schema-test'],
      ['bos.correlation_id', `delivery-notices-schema-test:${randomUUID()}`],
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

async function insertId(scope: Scope, sql: string, values: unknown[]): Promise<string> {
  const { rows } = await inTx(scope, (c) => c.query<{ id: string }>(sql, values));
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no row');
  return id;
}

/** The SQLSTATE and constraint a write is refused with. */
async function refusal(
  fn: () => Promise<unknown>,
): Promise<{ code: string | undefined; constraint: string | undefined }> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof DatabaseError) return { code: error.code, constraint: error.constraint };
    throw error;
  }
  throw new Error('expected the write to be refused');
}

function newPan(): string {
  return randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
}

/** A vendor party, its vendor row and its account in the scope's entity. */
async function insertVendor(scope: Scope): Promise<string> {
  const { partyId } = await createParty(app, { tenantId: scope.tenantId, kind: 'vendor' });
  await inTx(scope, async (c) => {
    await c.query(
      `INSERT INTO app.vendors (id, tenant_id, legal_name, kind, pan, country, created_by)
       VALUES ($1, $2, 'Himal Supplies Pvt. Ltd.', 'company', $3, 'NP', $4)`,
      [partyId, scope.tenantId, newPan(), scope.userId],
    );
    await c.query(
      `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
       VALUES ($1, $2, $3, 'NPR')`,
      [scope.tenantId, scope.organizationId, partyId],
    );
  });
  return partyId;
}

let seq = 0;

/** A draft PO of the vendor (no lines needed here). */
async function insertOrder(scope: Scope, vendorId: string): Promise<string> {
  const { departmentId } = await createDepartment(app, scope);
  const { costCenterId } = await createCostCenter(app, scope);
  const prId = await insertId(
    scope,
    `INSERT INTO app.purchase_requests
       (tenant_id, organization_id, number, request_type, department_id, requester_user_id, cost_center_id,
        justification, required_by, budget_code, currency, is_emergency)
     VALUES ($1, $2, $3, 'goods', $4, $5, $6, 'Delivery notice schema test', '2026-12-31', 'IT-2026', 'NPR', false)
     RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      `PR-${randomUUID()}`,
      departmentId,
      scope.userId,
      costCenterId,
    ],
  );
  seq += 1;
  return insertId(
    scope,
    `INSERT INTO app.purchase_orders
       (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency,
        payment_terms_days, approved_total, fx_rate, approved_total_npr, approved_band, created_by)
     VALUES ($1, $2, $3, $4, '2083/84', $5, $6, 'NPR', 30, 565.00, 1, 565.00, 'base', $7) RETURNING id`,
    [scope.tenantId, scope.organizationId, `PO-DN-${seq}`, seq, prId, vendorId, scope.userId],
  );
}

function insertNotice(
  scope: Scope,
  values: { poId: string; vendorId: string | null; status?: string },
): Promise<string> {
  return insertId(
    scope,
    `INSERT INTO app.vendor_delivery_notices
       (tenant_id, organization_id, purchase_order_id, vendor_party_id, vendor_reference, dispatched_on, status,
        submitted_by_user_id)
     VALUES ($1, $2, $3, $4, 'CH-1', '2026-12-01', $5, $6) RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      values.poId,
      values.vendorId,
      values.status ?? 'submitted',
      scope.userId,
    ],
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
}, 180_000);

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('the delivery notice tables on a migrated database', () => {
  it('tenancy, audit and row-level security checks find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    const ours = rls.filter((v) => v.table.startsWith('app.vendor_delivery_notice'));
    expect(ours, describeRlsViolations(ours)).toEqual([]);
  });

  it('a notice needs a vendor, and received and withdrawn carry their marks', async () => {
    const org = await createTenantWithEntity(app);
    const { userId } = await createStaffUser(app, org);
    const scope: Scope = { tenantId: org.tenantId, organizationId: org.organizationId, userId };
    const vendorA = await insertVendor(scope);
    const vendorB = await insertVendor(scope);
    const poA = await insertOrder(scope, vendorA);

    expect(await refusal(() => insertNotice(scope, { poId: poA, vendorId: null }))).toEqual({
      code: '23514',
      constraint: 'vendor_delivery_notices_vendor_check',
    });
    expect(
      await refusal(() =>
        insertNotice(scope, { poId: poA, vendorId: vendorA, status: 'received' }),
      ),
    ).toEqual({ code: '23514', constraint: 'vendor_delivery_notices_received_check' });
    expect(
      await refusal(() =>
        insertNotice(scope, { poId: poA, vendorId: vendorA, status: 'withdrawn' }),
      ),
    ).toEqual({ code: '23514', constraint: 'vendor_delivery_notices_withdrawn_check' });
    expect(await refusal(() => insertNotice(scope, { poId: poA, vendorId: vendorB }))).toEqual({
      code: '23503',
      constraint: 'vendor_delivery_notices_purchase_order_fk',
    });

    await expect(insertNotice(scope, { poId: poA, vendorId: vendorA })).resolves.toEqual(
      expect.any(String),
    );
  });
});
