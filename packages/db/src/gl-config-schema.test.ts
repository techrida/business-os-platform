// 0535_gl_config_changes (P7 unit F04), with src/schema/gl-config.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/gl-config-schema.test.ts
//
// What must hold:
//   * the Drizzle table describes the SQL (columns, constraints, index by name);
//   * checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * an applied change has applied_at and no other change has it.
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
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0535_gl_config_changes.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = { gl_config_changes: glConfigChanges };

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
});
