// 0301_domain_events (unit X-S03), with src/schema/events.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/events-schema.test.ts
//
// What must hold:
//   * the Drizzle table describes the SQL (columns, keys, checks, indexes by name);
//   * the table is a log: on the audit allowlist, with no audit trigger;
//   * checkTenancy(), checkAudit() and assertRls() find nothing on the migrated schema;
//   * rows are append-only, for the app role and for the owner;
//   * the tenant policy hides and refuses another tenant's rows, and a row belongs to an entity of its own tenant;
//   * the CHECKs refuse an unknown actor kind and a version below 1.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the scope set per
// transaction. Isolation is proven through the app role only: the owner skips the policy.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUDIT_ALLOWLIST, checkAudit } from './check-audit.js';
import { assertRls } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { DOMAIN_EVENT_ACTOR_KINDS, domainEvents } from './schema/events.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0301_domain_events.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  domain_events: domainEvents,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

/** An index column list as one comparable string; an expression such as lower("code") becomes (sql). */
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
    // Split on top-level commas only, so lower("code") stays one column.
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
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:events-schema-test'],
      ['bos.correlation_id', `events-schema-test:${randomUUID()}`],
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

async function newScope(): Promise<Scope> {
  const { tenantId, organizationId } = await createTenantWithEntity(app);
  return { tenantId, organizationId };
}

interface EventOverrides {
  tenant_id?: string;
  organization_id?: string;
  actor_kind?: string;
  type_version?: number;
}

/** Inserts one approval.decided row for `scope` (or the overridden keys) and returns its id. */
async function insertEvent(c: PoolClient, scope: Scope, overrides: EventOverrides = {}) {
  const row = {
    tenant_id: scope.tenantId,
    organization_id: scope.organizationId,
    actor_kind: 'system',
    type_version: 1,
    ...overrides,
  };
  const result = await c.query<{ id: string }>(
    `INSERT INTO app.domain_events
       (tenant_id, organization_id, type, type_version, entity_type, entity_id, payload,
        actor_kind, actor_id, correlation_id)
     VALUES ($1, $2, 'approval.decided', $3, 'approval_request', $4, '{}', $5,
        'system:events-schema-test', 'events-schema-test')
     RETURNING id`,
    [row.tenant_id, row.organization_id, row.type_version, randomUUID(), row.actor_kind],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no row');
  return id;
}

let A: Scope;
let B: Scope;

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:events-schema-test'],
    ['bos.correlation_id', 'events-schema-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
  A = await newScope();
  B = await newScope();
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0301_domain_events', () => {
  it('0301 and src/schema/events.ts describe the same table', () => {
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()]).toEqual(Object.keys(DRIZZLE));
    expect(getTableConfig(domainEvents).schema).toBe('app');
    // The primary key is inline in the SQL column line and not a named constraint on either side.
    const sqlShape = parsed.get('domain_events') ?? { columns: [], constraints: [], indexes: [] };
    expect(sorted(drizzleShape(domainEvents))).toEqual(sorted(sqlShape));
  });

  it('is a log: on the audit allowlist, with no audit trigger', async () => {
    expect(SQL_TEXT).not.toContain('audit.attach');
    expect(AUDIT_ALLOWLIST).toContain('app.domain_events');
    await expect(checkAudit(owner)).resolves.toEqual([]);
  });

  it('passes the tenancy check and the tenant policy check', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(assertRls(owner)).resolves.toBeUndefined();
  });

  it('keeps the actor kind allow-list equal to the exported list', () => {
    const m = /"domain_events_actor_kind_check" CHECK \("actor_kind" in \(([^)]*)\)\)/.exec(
      SQL_TEXT,
    );
    expect(m).not.toBeNull();
    const values = (m?.[1] ?? '').split(',').map((v) => v.trim().replaceAll("'", ''));
    expect(values).toEqual([...DOMAIN_EVENT_ACTOR_KINDS]);
  });

  it('rows are append-only for the app role and for the owner', async () => {
    const id = await inTx(app, A, (c) => insertEvent(c, A));
    const refused = { code: '23514', constraint: 'domain_events_append_only' };
    for (const pool of [app, owner]) {
      await expect(
        inTx(pool, A, (c) =>
          c.query(`UPDATE app.domain_events SET type = 'x' WHERE id = $1`, [id]),
        ),
      ).rejects.toMatchObject(refused);
      await expect(
        inTx(pool, A, (c) => c.query('DELETE FROM app.domain_events WHERE id = $1', [id])),
      ).rejects.toMatchObject(refused);
    }
    const still = await owner.query('SELECT type FROM app.domain_events WHERE id = $1', [id]);
    expect(still.rows).toEqual([{ type: 'approval.decided' }]);
  });

  it('tenant B reads no event of tenant A and cannot write one for A', async () => {
    // Two tenants made for this test, so the counts see only its own rows.
    const a = await newScope();
    const b = await newScope();
    await inTx(app, a, (c) => insertEvent(c, a));
    const count = (c: PoolClient) =>
      c.query<{ n: number }>('SELECT count(*)::int AS n FROM app.domain_events');
    await expect(inTx(app, b, count)).resolves.toMatchObject({ rows: [{ n: 0 }] });
    await expect(inTx(app, b, (c) => insertEvent(c, a))).rejects.toMatchObject({ code: '42501' });
    await expect(inTx(app, a, count)).resolves.toMatchObject({ rows: [{ n: 1 }] });
  });

  it('an event belongs to an entity of its own tenant', async () => {
    await expect(
      inTx(app, A, (c) => insertEvent(c, A, { organization_id: B.organizationId })),
    ).rejects.toMatchObject({ code: '23503', constraint: 'domain_events_tenant_org_fk' });
  });

  it('refuses an unknown actor kind and a version below 1', async () => {
    await expect(
      inTx(app, A, (c) => insertEvent(c, A, { actor_kind: 'robot' })),
    ).rejects.toMatchObject({ code: '23514', constraint: 'domain_events_actor_kind_check' });
    await expect(inTx(app, A, (c) => insertEvent(c, A, { type_version: 0 }))).rejects.toMatchObject(
      { code: '23514', constraint: 'domain_events_type_version_check' },
    );
    await expect(
      inTx(app, A, (c) => insertEvent(c, A, { actor_kind: 'machine' })),
    ).resolves.toEqual(expect.any(String));
  });
});
