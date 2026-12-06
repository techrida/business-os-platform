// 0308_integration_connections and 0309_integration_calls (P7 unit X-S06), with src/schema/integrations.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/integrations-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraints and indexes by name);
//   * checkTenancy() and checkAudit() find nothing, and both tables carry the tenant_isolation policy;
//   * a call names a connection of its own entity (composite FK);
//   * one idempotency key per connection and direction;
//   * the audit trail ignores the runtime counters and never holds the sealed credentials.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the entity set per
// transaction.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { integrationCalls, integrationConnections } from './schema/integrations.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = ['0308_integration_connections', '0309_integration_calls']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  integration_connections: integrationConnections,
  integration_calls: integrationCalls,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

/** An index column list as one comparable string; the sort direction is not part of the name check. */
const indexColumns = (list: string[]) =>
  list
    .map((c) =>
      c
        .replaceAll('"', '')
        .replace(/ DESC$/, '')
        .trim(),
    )
    .join(',');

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
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\)/g,
  )) {
    tables
      .get(m[2] ?? '')
      ?.indexes.push(`${m[1] ?? ''} (${indexColumns((m[3] ?? '').split(','))})`);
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

describe('0308/0309 and src/schema/integrations.ts', () => {
  const parsed = parseSql(SQL_TEXT);

  it('D1 the Drizzle tables describe the SQL', () => {
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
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
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:integrations-test'],
      ['bos.correlation_id', `integrations-test:${randomUUID()}`],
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

/** A tenant with its default entity and a founder user. */
async function newScope(): Promise<Scope & { userId: string }> {
  const t = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, { ...t, roleKeys: ['founder'] });
  return { tenantId: t.tenantId, organizationId: t.organizationId, userId };
}

/** A second legal entity of `tenantId`. */
async function insertEntity(scope: Scope): Promise<string> {
  const id = randomUUID();
  await inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [id, scope.tenantId, `E-${id}`],
    ),
  );
  return id;
}

async function insertConnection(scope: Scope & { userId: string }): Promise<string> {
  const id = randomUUID();
  await inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.integration_connections
         (id, tenant_id, organization_id, adapter_key, name, credentials_ciphertext, created_by)
       VALUES ($1, $2, $3, 'echo', $4, '\\x0102'::bytea, $5)`,
      [id, scope.tenantId, scope.organizationId, `Echo ${id}`, scope.userId],
    ),
  );
  return id;
}

function insertCall(
  scope: Scope,
  connectionId: string,
  direction: 'out' | 'in',
  key: string,
): Promise<unknown> {
  return inTx(app, scope, (c) =>
    c.query(
      `INSERT INTO app.integration_calls
         (tenant_id, organization_id, connection_id, direction, operation, idempotency_key)
       VALUES ($1, $2, $3, $4, 'echo', $5)`,
      [scope.tenantId, scope.organizationId, connectionId, direction, key],
    ),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:integrations-test'],
    ['bos.correlation_id', 'integrations-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('integration tables on a migrated database', () => {
  it('D2 checkTenancy, checkAudit and both tables carry the tenant policy', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const { rows } = await owner.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies
        WHERE schemaname = 'app' AND policyname = 'tenant_isolation'
          AND tablename IN ('integration_connections', 'integration_calls')
        ORDER BY tablename`,
    );
    expect(rows.map((r) => r.tablename)).toEqual(['integration_calls', 'integration_connections']);
  });

  it('D3 a call must name a connection of its own entity', async () => {
    const scope = await newScope();
    const connectionId = await insertConnection(scope);
    const second = await insertEntity(scope);
    await expect(
      insertCall({ tenantId: scope.tenantId, organizationId: second }, connectionId, 'out', 'k'),
    ).rejects.toMatchObject({ code: '23503', constraint: 'integration_calls_connection_fk' });
  });

  it('D4 the same key twice on one connection and direction is refused, other direction allowed', async () => {
    const scope = await newScope();
    const connectionId = await insertConnection(scope);
    await insertCall(scope, connectionId, 'out', 'k');
    await expect(insertCall(scope, connectionId, 'out', 'k')).rejects.toMatchObject({
      code: '23505',
      constraint: 'integration_calls_tenant_connection_direction_key_unique',
    });
    await expect(insertCall(scope, connectionId, 'in', 'k')).resolves.toBeDefined();
  });

  it('D5 a connection update audits status but not the runtime counters or credentials', async () => {
    const scope = await newScope();
    const connectionId = await insertConnection(scope);
    const events = async () =>
      (
        await owner.query<{ action: string; after: Record<string, unknown> | null }>(
          `SELECT action, after FROM audit.audit_events
            WHERE tenant_id = $1 AND entity_type = 'integration_connections' AND entity_id = $2
            ORDER BY occurred_at, id`,
          [scope.tenantId, connectionId],
        )
      ).rows;
    const inserted = await events();
    expect(inserted.map((e) => e.action)).toEqual(['integration_connections.insert']);
    expect(inserted[0]?.after).not.toHaveProperty('credentials_ciphertext');

    await inTx(app, scope, (c) =>
      c.query(
        `UPDATE app.integration_connections
            SET consecutive_failures = 4, last_ok_at = now(), last_error = 'x', sync_cursor = '{}'
          WHERE id = $1`,
        [connectionId],
      ),
    );
    expect(await events()).toHaveLength(1);

    await inTx(app, scope, (c) =>
      c.query(`UPDATE app.integration_connections SET status = 'active' WHERE id = $1`, [
        connectionId,
      ]),
    );
    const after = await events();
    expect(after.map((e) => e.action)).toEqual([
      'integration_connections.insert',
      'integration_connections.update',
    ]);
    expect(after[1]?.after).not.toHaveProperty('credentials_ciphertext');
  });
});
